import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeRigs, rig, install } from "./install-rig.ts";

setDefaultTimeout(15_000);
afterEach(removeRigs);

describe("install.sh and the agent skill (#2653)", () => {
  test("does not install the agent skill by default, even when the host offers skill install", () => {
    const r = rig("Linux");
    mkdirSync(join(r.home, ".claude"), { recursive: true });
    writeFileSync(join(r.root, "help"), "doriface-host skill install [--dir <dir>]... | skill status [--json]\n");
    const run = install(r, ["--no-pair"]);
    expect(run.code).toBe(0);
    expect(run.calls.some((call) => call.startsWith("doriface-host skill"))).toBe(false);
    expect(existsSync(join(r.home, ".agents", "skills"))).toBe(false);
    expect(existsSync(join(r.home, ".claude", "skills"))).toBe(false);
    expect(run.calls).toContain("systemctl --user restart doriface-host.service");
  });

  test("with --install-skills, installs the agent skill with the installer's state dir before the service", () => {
    const r = rig("Linux");
    writeFileSync(join(r.root, "help"), "doriface-host skill install [--dir <dir>]... | skill status [--json]\n");
    const run = install(r, ["--no-pair", "--install-skills"]);
    expect(run.code).toBe(0);
    const state = join(r.home, ".local", "state", "doriface-host");
    expect(run.calls.slice(1, 4)).toEqual([
      "doriface-host --install-hc",
      "doriface-host --help",
      `doriface-host skill install --state-dir ${state}`,
    ]);
    expect(run.calls).toContain("systemctl --user restart doriface-host.service");
  });

  test("with --install-skills, a skill install failure is reported and the host is installed anyway", () => {
    const r = rig("Linux");
    writeFileSync(join(r.root, "help"), "doriface-host skill install\n");
    writeFileSync(join(r.root, "skill-exit"), "1");
    const run = install(r, ["--no-pair", "--install-skills"]);
    expect(run.code).toBe(0);
    expect(run.out).toContain("the agent skill was not installed; install it later with:");
    expect(run.calls).toContain("systemctl --user restart doriface-host.service");
  });
});
