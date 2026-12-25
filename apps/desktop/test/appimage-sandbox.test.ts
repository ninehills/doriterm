import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateAppRunScript } from "app-builder-lib/out/targets/appimage/appImageUtil";

/**
 * The AppImage's AppRun (patches/app-builder-lib@26.18.0.patch) decides whether Chromium's OS sandbox can run before the
 * app starts. These cases run the generated AppRun in a scratch AppDir whose app only records its arguments, with
 * unshare, stat and findmnt stood in on PATH.
 */
const scratch = mkdtempSync(join(tmpdir(), "dt-apprun-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const APP_RUN = generateAppRunScript({
  DesktopFileName: "Doriterm.desktop",
  ExecutableName: "Doriterm",
  ProductName: "Doriterm",
  ProductFilename: "Doriterm",
  ResourceName: "appimagekit-Doriterm",
});

const SYSTEM_TOOLS = ["bash", "dirname", "readlink", "cat", "env"];
const which = (tool: string): string => {
  const found = Bun.which(tool);
  if (found === null) throw new Error(`${tool} is not on PATH`);
  return found;
};

interface Machine {
  /** What `unshare -Ur true` prints and exits with; undefined: no unshare on the machine. */
  readonly unshare?: { readonly status: number; readonly out?: string };
  /** What `stat -L -c '%u %a'` prints for the helper; a status other than 0 is a failed read. */
  readonly stat?: { readonly status: number; readonly out: string };
  /** The helper's mount options as findmnt prints them; a status other than 0 is a failed read. */
  readonly findmnt?: { readonly status: number; readonly out: string };
}

let runs = 0;
const stub = (dir: string, name: string, { status, out = "" }: { status: number; out?: string }): void => {
  writeFileSync(join(dir, name), `#!/bin/sh\n${out === "" ? "" : `echo '${out}' >&2\n`}exit ${status}\n`, {
    mode: 0o755,
  });
};

async function launch(machine: Machine, args: readonly string[] = []) {
  runs += 1;
  const appDir = join(scratch, `app-${runs}`);
  const bin = join(scratch, `bin-${runs}`);
  mkdirSync(appDir);
  mkdirSync(bin);
  writeFileSync(join(appDir, "AppRun"), APP_RUN, { mode: 0o755 });
  writeFileSync(join(appDir, "Doriterm"), `#!/bin/sh\nprintf '%s\\n' "$@" > "$APPDIR/launched"\n`, { mode: 0o755 });
  writeFileSync(join(appDir, "chrome-sandbox"), "");
  for (const tool of SYSTEM_TOOLS) symlinkSync(which(tool), join(bin, tool));
  if (machine.unshare !== undefined) stub(bin, "unshare", machine.unshare);
  if (machine.stat !== undefined) stub(bin, "stat", machine.stat);
  if (machine.findmnt !== undefined) {
    writeFileSync(
      join(bin, "findmnt"),
      `#!/bin/sh\n${machine.findmnt.status === 0 ? `echo '${machine.findmnt.out}'` : `echo '${machine.findmnt.out}' >&2`}\nexit ${machine.findmnt.status}\n`,
      { mode: 0o755 },
    );
  }
  chmodSync(bin, 0o755);
  const child = Bun.spawn([join(appDir, "AppRun"), ...args], {
    env: { PATH: bin, APPDIR: appDir, HOME: scratch },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  const launched = join(appDir, "launched");
  return {
    status,
    stderr: stderr.split("\n").filter((line) => line !== ""),
    args: existsSync(launched)
      ? readFileSync(launched, "utf8")
          .split("\n")
          .filter((line) => line !== "")
      : undefined,
  };
}

const knob = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8").trim() : "");

const DENIED = { status: 1, out: "unshare: write failed /proc/self/uid_map: Operation not permitted" };
const ROOT_SETUID = { status: 0, out: "0 4755" };
const SETUID_MOUNT = { status: 0, out: "rw,relatime" };

describe.skipIf(process.platform === "win32")("the AppImage's sandbox decision (#3893)", () => {
  test("user namespaces work: the sandbox stays on and nothing is logged", async () => {
    expect(await launch({ unshare: { status: 0 } }, ["doriface://x"])).toEqual({
      status: 0,
      stderr: [],
      args: ["doriface://x"],
    });
  });

  test("no user namespaces but a usable setuid helper: the sandbox stays on", async () => {
    expect(await launch({ unshare: DENIED, stat: ROOT_SETUID, findmnt: SETUID_MOUNT })).toEqual({
      status: 0,
      stderr: [],
      args: [],
    });
  });

  test("neither: the app starts with --no-sandbox and says so in exactly one line", async () => {
    const { status, stderr, args } = await launch({ unshare: DENIED, stat: { status: 0, out: "1000 755" } }, ["a"]);
    expect({ status, args }).toEqual({ status: 0, args: ["--no-sandbox", "a"] });
    expect(stderr).toHaveLength(1);
    expect(stderr[0]).toContain("neither unprivileged user namespaces nor the setuid sandbox");
  });

  test("a root-owned helper on a nosuid mount is not usable: the sandbox is off, said once", async () => {
    const { args, stderr } = await launch({
      unshare: DENIED,
      stat: ROOT_SETUID,
      findmnt: { status: 0, out: "rw,nosuid,nodev" },
    });
    expect(args).toEqual(["--no-sandbox"]);
    expect(stderr).toHaveLength(1);
  });

  test("an unshare that fails for another reason stops the launch, and the app never starts", async () => {
    const { status, stderr, args } = await launch({ unshare: { status: 1, out: "unshare: unrecognized option '-r'" } });
    expect({ status, args }).toEqual({ status: 1, args: undefined });
    expect(stderr).toHaveLength(1);
    expect(stderr[0]).toContain("could not tell whether user namespaces work");
  });

  test("a helper whose owner cannot be read stops the launch", async () => {
    const { status, args } = await launch({ unshare: DENIED, stat: { status: 1, out: "stat: Permission denied" } });
    expect({ status, args }).toEqual({ status: 1, args: undefined });
  });

  test("a helper whose mount cannot be read stops the launch", async () => {
    const { status, args } = await launch({ unshare: DENIED, stat: ROOT_SETUID });
    expect({ status, args }).toEqual({ status: 1, args: undefined });
  });

  test("with no unshare on the machine, only a kernel that disables user namespaces turns the sandbox off", async () => {
    const disabled =
      knob("/proc/sys/user/max_user_namespaces") === "0" || knob("/proc/sys/kernel/unprivileged_userns_clone") === "0";
    const { status, args } = await launch({ stat: { status: 0, out: "1000 755" } });
    expect({ status, args }).toEqual(disabled ? { status: 0, args: ["--no-sandbox"] } : { status: 1, args: undefined });
  });

  test("a person's own --no-sandbox is passed through without a probe or a line", async () => {
    expect(await launch({ unshare: { status: 1, out: "unshare: something else" } }, ["--no-sandbox"])).toEqual({
      status: 0,
      stderr: [],
      args: ["--no-sandbox"],
    });
  });
});
