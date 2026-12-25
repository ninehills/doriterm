import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardFor } from "./git-guard.ts";
import { GIT_TIMED_OUT, type GitAnswer, type ReadGit } from "./git-run.ts";
import { populatedSubmodules } from "./git-submodules.ts";

let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const env = { PATH: "/nonexistent" };
const ok = (out: string): GitAnswer => ({ code: 0, out });
const failed: GitAnswer = { code: 128, out: "" };

/** A git that answers each command as `answers` says, keyed by its first argument, and records what it was asked. */
function scripted(answers: Readonly<Record<string, GitAnswer | ((args: readonly string[]) => GitAnswer)>>): {
  read: ReadGit;
  asked: string[];
} {
  const asked: string[] = [];
  const read: ReadGit = async (_dir, args) => {
    asked.push(args[0] ?? "");
    const answer = answers[args[0] ?? ""] ?? failed;
    return typeof answer === "function" ? answer(args) : answer;
  };
  return { read, asked };
}

/** A repository that names a program of its own in local config, as `git config --show-scope` prints it. */
const ownFilter = (driver: string) => ok(`local\0filter.${driver}.clean\nrun-me\0`);

describe("a read the guard cannot complete reads nothing", () => {
  test("the repository's own config failing to read", async () => {
    dir = mkdtempSync(join(tmpdir(), "guard-"));
    const { read } = scripted({
      version: ok("git version 2.43.0\n"),
      "rev-parse": ok(`${dir}\n`),
      "ls-files": ok(""),
      config: failed,
    });
    expect(await guardFor(dir, read, env)).toBeUndefined();
  });

  test("the index failing to list", async () => {
    dir = mkdtempSync(join(tmpdir(), "guard-"));
    const { read } = scripted({
      version: ok("git version 2.43.0\n"),
      "rev-parse": ok(`${dir}\n`),
      "ls-files": failed,
      config: ok(""),
    });
    expect(await guardFor(dir, read, env)).toBeUndefined();
  });

  test("git naming no work tree for a directory that exists", async () => {
    dir = mkdtempSync(join(tmpdir(), "guard-"));
    const { read } = scripted({ version: ok("git version 2.43.0\n"), "rev-parse": failed, config: ownFilter("x") });
    expect(await guardFor(dir, read, env)).toBeUndefined();
  });

  test("a driver only GIT_CONFIG_COUNT can override, when git's version is not known", async () => {
    dir = mkdtempSync(join(tmpdir(), "guard-"));
    const local = (args: readonly string[]) =>
      args.includes("--local") ? ok("filter.a=b.clean\nrun-me\0") : { code: 1, out: "" };
    const { read } = scripted({ version: failed, "rev-parse": ok(`${dir}\n`), "ls-files": ok(""), config: local });
    // Without a version the scoped read is the per-scope one: local answers the filter, the others match nothing.
    // Its own PATH: the version is remembered per PATH, and the tests above answered one for theirs.
    expect(await guardFor(dir, read, { PATH: "/nonexistent/unknown-version" })).toBeUndefined();
  });
});

/** A git that times out on `step`, answering the rest like a repository with its own filter, recording what it was asked. */
const slow = (step: string) => {
  const answers: Record<string, GitAnswer | ((args: readonly string[]) => GitAnswer)> = {
    version: ok("git version 2.43.0\n"),
    "rev-parse": ok(`${dir}\n`),
    "ls-files": ok(""),
    config: ownFilter("x"),
  };
  const asked: string[] = [];
  const read: ReadGit = async (_dir, args) => {
    asked.push(args[0] ?? "");
    if (args[0] === step) return GIT_TIMED_OUT;
    const answer = answers[args[0] ?? ""] ?? failed;
    return typeof answer === "function" ? answer(args) : answer;
  };
  return { read, asked };
};

describe("a guard read that times out yields no guard, and status is never run", () => {
  for (const step of ["rev-parse", "ls-files", "config"]) {
    test(`git timing out on ${step}`, async () => {
      dir = mkdtempSync(join(tmpdir(), "guard-"));
      const { read, asked } = slow(step);
      expect(await guardFor(dir, read, env)).toBe(GIT_TIMED_OUT);
      expect(asked).toContain(step);
      expect(asked).not.toContain("status");
    });
  }
});

describe("missing inputs", () => {
  test("a directory that is gone needs no guard: its status fails by itself", async () => {
    dir = mkdtempSync(join(tmpdir(), "guard-"));
    const { read } = scripted({ version: ok("git version 2.43.0\n"), "rev-parse": failed });
    expect(await guardFor(join(dir, "gone"), read, env)).toEqual({
      top: "",
      overrides: [],
      ignoreSubmodulesDirty: false,
      noRenames: true,
    });
  });

  test("an index whose location cannot be read is listed by git every time, never taken as empty", async () => {
    dir = mkdtempSync(join(tmpdir(), "guard-"));
    writeFileSync(join(dir, ".git"), "not a gitdir pointer\n");
    const { read, asked } = scripted({ "ls-files": ok("") });
    expect(await populatedSubmodules(dir, read)).toEqual({ repos: [], capped: false });
    expect(await populatedSubmodules(dir, read)).toEqual({ repos: [], capped: false });
    expect(asked).toEqual(["ls-files", "ls-files"]);
  });
});
