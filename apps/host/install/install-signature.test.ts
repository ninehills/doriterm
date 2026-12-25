import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { RELEASE_PUBLIC_KEYS, releasePublicKey, signRelease } from "@doriface/crypto";
import { install, removeRigs, rig, SCRIPT, sha256, stub, type Rig } from "./install-rig.ts";

// Each case runs the real installer; see install.test.ts for how this budget was measured (#2487). The Perl check does
// its Ed25519 arithmetic in pure Perl, three checks in a run, so its cases keep a wider margin.
setDefaultTimeout(30_000);
afterEach(removeRigs);

const SECRET = new Uint8Array(32).fill(7);
const BIN = (r: Rig): string => join(r.home, ".local", "bin", "doriface-host");
// The verifier tools this machine has, after the rig's stubs; a stub that fails hides the real tool behind it.
const TOOLS = [...new Set(["python3", "perl", "openssl"].map((tool) => dirname(Bun.which(tool) ?? "/usr/bin/x")))];
const hide = (r: Rig, ...tools: readonly string[]): void => {
  for (const tool of tools) stub(r.stubs, tool, "exit 1");
};

/** A rig whose installer trusts the test key in place of the release key, and whose release that key signed. */
function signedRig(system: "Linux" | "Darwin" = "Linux"): Rig {
  const r = rig(system);
  const script = join(r.root, "install.sh");
  const keys = `RELEASE_KEYS="${releasePublicKey(SECRET)}"`;
  writeFileSync(script, readFileSync(SCRIPT, "utf8").replace(/^RELEASE_KEYS=".*"$/m, keys));
  const sums = readFileSync(join(r.release, "SHA256SUMS.txt"));
  writeFileSync(join(r.release, "SHA256SUMS.txt.sig"), signRelease(sums, SECRET));
  return { ...r, script };
}

const ranDownload = (calls: readonly string[]): boolean =>
  calls.some((call) => call.startsWith("doriface-host verify"));

describe("install.sh checks SHA256SUMS.txt's signature itself", () => {
  test("carries exactly the release keys the shipped builds trust", () => {
    const line = /^RELEASE_KEYS="(.*)"$/m.exec(readFileSync(SCRIPT, "utf8"))?.[1];
    expect(line?.split(" ")).toEqual([...RELEASE_PUBLIC_KEYS]);
  });

  test("a signature that does not verify stops the install before any downloaded byte runs", () => {
    const r = rig("Linux");
    const ran = join(r.root, "ran");
    // A download that matches SHA256SUMS.txt and leaves a mark whenever it is run, with any argument.
    const host = `#!/bin/sh\necho "$*" >> "${ran}"\n`;
    writeFileSync(join(r.release, "doriface-host-linux-x64"), host);
    writeFileSync(join(r.release, "SHA256SUMS.txt"), `${sha256(host)}  doriface-host-linux-x64\n`);
    writeFileSync(join(r.release, "SHA256SUMS.txt.sig"), `${Buffer.alloc(64).toString("base64")}\n`);
    const run = install(r, ["--version", "v0.1.63", "--no-pair"]);
    expect(existsSync(ran)).toBe(false);
    expect(run.code).toBe(1);
    expect(run.err).toContain("SHA256SUMS.txt is not signed by a Doriterm release key; nothing was installed");
    expect(existsSync(BIN(r))).toBe(false);
    expect(run.calls).toEqual(["systemctl --user show-environment"]);
  });

  for (const [tool, hidden] of [
    ["openssl", []],
    ["python3", ["openssl"]],
    ["perl", ["openssl", "python3"]],
  ] as const) {
    test(`a release its key signed installs, checked by ${tool}, with the same output as before`, () => {
      const r = signedRig();
      hide(r, ...hidden);
      const run = install(r, ["--version", "v0.1.63", "--no-service", "--no-pair"], TOOLS);
      expect(run.err).toBe("");
      expect(run.code).toBe(0);
      expect(run.out).toContain(
        "\nSHA256SUMS.txt is signed by a Doriterm release key\nDoriterm: installed doriface-host at",
      );
      expect(ranDownload(run.calls)).toBe(false);
      expect(existsSync(BIN(r))).toBe(true);
    });
  }

  test("with no such tool, the host an earlier run installed checks it, and the download does not", () => {
    const r = signedRig();
    hide(r, "openssl", "python3", "perl");
    mkdirSync(dirname(BIN(r)), { recursive: true });
    const good = join(r.root, "good.sig");
    writeFileSync(good, readFileSync(join(r.release, "SHA256SUMS.txt.sig")));
    const installed = [
      `if [ "$1" = --help ]; then echo "verify-release <SHA256SUMS.txt> <SHA256SUMS.txt.sig>"; fi`,
      `if [ "$1" = verify-release ]; then echo "installed-host verify-release" >> "${r.log}"; cmp -s "$3" "${good}"; exit; fi`,
    ].join("\n");
    stub(dirname(BIN(r)), "doriface-host", installed);
    const run = install(r, ["--version", "v0.1.63", "--no-service", "--no-pair"]);
    expect(run.code).toBe(0);
    expect(run.calls.filter((call) => call === "installed-host verify-release")).toHaveLength(2);
    expect(ranDownload(run.calls)).toBe(false);
  });

  test("a tool that accepts any signature is passed over, so a bad signature still installs nothing", () => {
    const r = signedRig();
    writeFileSync(join(r.release, "SHA256SUMS.txt.sig"), `${Buffer.alloc(64, 1).toString("base64")}\n`);
    hide(r, "openssl");
    stub(r.stubs, "python3", "exit 0");
    const run = install(r, ["--version", "v0.1.63", "--no-service", "--no-pair"], TOOLS);
    expect(run.code).toBe(1);
    expect(run.err).toContain("SHA256SUMS.txt is not signed by a Doriterm release key; nothing was installed");
    expect(existsSync(BIN(r))).toBe(false);
  });

  test("an empty signature file for a signed release installs nothing and runs nothing it downloaded", () => {
    const r = signedRig();
    writeFileSync(join(r.release, "SHA256SUMS.txt.sig"), "");
    const run = install(r, ["--version", "v0.1.63", "--no-service", "--no-pair"], TOOLS);
    expect(run.code).toBe(1);
    expect(run.err).toContain("SHA256SUMS.txt is not signed by a Doriterm release key; nothing was installed");
    expect(ranDownload(run.calls)).toBe(false);
    expect(existsSync(BIN(r))).toBe(false);
  });

  test("a tool that passes the self-test but fails on the release's own check installs nothing", () => {
    const r = signedRig();
    hide(r, "openssl");
    // The real python3 for the self-test pair; an error for anything else, as a crash midway would be.
    const real = Bun.which("python3") ?? "/usr/bin/python3";
    stub(r.stubs, "python3", `case "$2" in *self-test*) exec "${real}" "$@" ;; *) exit 3 ;; esac`);
    const run = install(r, ["--version", "v0.1.63", "--no-service", "--no-pair"], TOOLS);
    expect(run.code).toBe(1);
    expect(run.err).toContain("SHA256SUMS.txt is not signed by a Doriterm release key; nothing was installed");
    expect(ranDownload(run.calls)).toBe(false);
    expect(existsSync(BIN(r))).toBe(false);
  });

  test("where no tool can check the signature, one line says so and nothing is installed or run", () => {
    const r = signedRig();
    hide(r, "openssl", "python3", "perl");
    const run = install(r, ["--version", "v0.1.63", "--no-service", "--no-pair"]);
    expect(run.code).toBe(1);
    expect(run.err.trim().split("\n")).toEqual([
      "Doriterm: no tool here can check SHA256SUMS.txt's signature: install openssl (with Ed25519), python3 or perl; nothing was installed",
    ]);
    expect(ranDownload(run.calls)).toBe(false);
    expect(existsSync(BIN(r))).toBe(false);
  });

  test("a Mac without the developer tools never starts Apple's python3 stand-in", () => {
    const r = signedRig("Darwin");
    hide(r, "openssl", "xcode-select");
    stub(r.stubs, "python3", `echo "python3 $*" >> "${r.log}"; exit 1`);
    const run = install(r, ["--version", "v0.1.63", "--no-service", "--no-pair"], TOOLS);
    expect(run.code).toBe(0);
    expect(run.calls.some((call) => call.startsWith("python3"))).toBe(false);
  });

  test("the latest release from the default base installs nothing without its signature", () => {
    const r = rig("Linux");
    const releases = join(r.root, "releases");
    mkdirSync(join(releases, "latest"), { recursive: true });
    Bun.spawnSync(["ln", "-s", r.release, join(releases, "latest", "download")]);
    const env = { HOME: r.home, PATH: [r.stubs, "/usr/bin", "/bin"].join(":"), TMPDIR: r.root };
    const run = Bun.spawnSync(["/bin/sh", SCRIPT, "--no-service", "--no-pair"], {
      env: { ...env, DORIFACE_GITHUB_RELEASES: `file://${releases}` },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(run.exitCode).toBe(1);
    expect(run.stderr.toString()).toContain(
      "the latest release is signed, but no SHA256SUMS.txt.sig came with it; nothing was installed",
    );
    expect(existsSync(BIN(r))).toBe(false);
  });
});
