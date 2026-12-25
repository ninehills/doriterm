import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { joinTargetOf } from "../../src/commands/mesh-join.ts";
import { SetupError, setupPaths } from "./render.ts";
import { joinMesh, type Ran, type RunOptions, type SetupContext } from "./setup.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const LINK = "doriface://pair#h=abc&k=key&s=sig&p=secret&r=wss%3A%2F%2Frelay&m=1";

test("setup join hands the host the link's file, never the link itself on a command line (#821)", async () => {
  const root = mkdtempSync(join(tmpdir(), "dt-setup-join-"));
  roots.push(root);
  const from = join(root, "join-link");
  writeFileSync(from, `${LINK}\n`, { mode: 0o600 });
  const commands: (readonly string[])[] = [];
  const context: SetupContext = {
    os: "linux",
    home: root,
    env: {},
    report: () => {},
    options: {},
    run: (command: readonly string[], _options?: RunOptions): Promise<Ran> => {
      commands.push(command);
      return Promise.resolve({ code: 0, stdout: "joined mesh m1\n", stderr: "" });
    },
  };
  const paths = setupPaths("linux", root, {}, { bun: "/bin/bun", hc: "/bin/hc", shell: "/bin/sh" }, { src: root });
  await joinMesh(context, paths, from);
  expect(commands).toHaveLength(1);
  const [command] = commands;
  expect(command?.some((arg) => arg.includes("secret"))).toBe(false);
  expect(command?.slice(command.indexOf("join"), command.indexOf("join") + 3)).toEqual(["join", "--from-file", from]);
  // The link is single use: once the join answered, its file is gone.
  expect(existsSync(from)).toBe(false);
});

// A synthetic link with blank lines before it, spaces around it and a note after it (#1917).
const MULTI_LINE = `\n  \n  ${LINK}  \n# a note left beside the link\n`;

function joinContext(root: string, said: (from: string) => Ran): { context: SetupContext; reports: string[] } {
  const reports: string[] = [];
  const context: SetupContext = {
    os: "linux",
    home: root,
    env: {},
    report: (...parts: readonly unknown[]) => reports.push(parts.join(" ")),
    options: {},
    run: (command: readonly string[]): Promise<Ran> =>
      Promise.resolve(said(command[command.indexOf("--from-file") + 1] ?? "")),
  };
  return { context, reports };
}

test("setup hides the line mesh join joins with, from a multi-line link file (#1917)", async () => {
  const root = mkdtempSync(join(tmpdir(), "dt-setup-join-"));
  roots.push(root);
  const from = join(root, "join-link");
  writeFileSync(from, MULTI_LINE, { mode: 0o600 });
  const paths = setupPaths("linux", root, {}, { bun: "/bin/bun", hc: "/bin/hc", shell: "/bin/sh" }, { src: root });
  // The host picks the link the way `mesh join --from-file` does, and quotes it back in its failure.
  const picked: string[] = [];
  const { context, reports } = joinContext(root, (file) => {
    const link = joinTargetOf(undefined, file);
    picked.push(link);
    return { code: 1, stdout: "", stderr: `mesh join: not a mesh link: ${link}\n` };
  });
  const failed = await joinMesh(context, paths, from).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(picked).toEqual([LINK]);
  if (!(failed instanceof SetupError)) throw new Error(`expected a SetupError, got ${String(failed)}`);
  expect(failed.message).not.toContain(LINK);
  expect(failed.message).toContain("<link>");
  expect(reports.join("\n")).not.toContain(LINK);
});

test("setup and mesh join both refuse a link file of blank lines (#1917)", async () => {
  const root = mkdtempSync(join(tmpdir(), "dt-setup-join-"));
  roots.push(root);
  const from = join(root, "join-link");
  writeFileSync(from, "\n  \n\t\n", { mode: 0o600 });
  const paths = setupPaths("linux", root, {}, { bun: "/bin/bun", hc: "/bin/hc", shell: "/bin/sh" }, { src: root });
  const { context } = joinContext(root, () => ({ code: 0, stdout: "", stderr: "" }));
  expect(() => joinTargetOf(undefined, from)).toThrow("holds no mesh pairing link or code");
  await expect(joinMesh(context, paths, from)).rejects.toBeInstanceOf(SetupError);
});
