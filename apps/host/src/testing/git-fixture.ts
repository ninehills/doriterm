import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Scratch repositories under a git of their own: no system config, a global config file of the fixture's, and a `bin`
 * first on PATH where a test puts stand-ins for git-lfs and git-crypt. Every program a test configures records to `marker`.
 */
export interface GitFixture {
  readonly root: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly marker: string;
  /** A shell command that appends `tag` to the marker and passes its input through, for a config value. */
  recorder(tag: string): string;
  git(cwd: string, ...args: string[]): string;
  /** A repository with one committed file, `f`, and `attributes` committed as its .gitattributes. */
  repo(name: string, attributes?: string): string;
  /** Moves a file's mtime so git has to read it again: same bytes, stat-dirty. */
  statDirty(file: string): void;
  /** Installs `bin/<name>` running `script` (sh). */
  tool(name: string, script: string): string;
  /** What the configured programs and the stand-ins recorded, or "" when none ran. */
  ran(): string;
  dispose(): void;
}

export function gitFixture(prefix: string): GitFixture {
  const root = mkdtempSync(join(tmpdir(), `${prefix}-`));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const marker = join(root, "marker");
  const globalConfig = join(root, "gitconfig");
  writeFileSync(globalConfig, "");
  const env = {
    ...process.env,
    HOME: root,
    XDG_CONFIG_HOME: root,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: globalConfig,
    PATH: `${bin}:${process.env["PATH"] ?? ""}`,
  };
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
      cwd,
      encoding: "utf8",
      env,
    });
  return {
    root,
    env,
    marker,
    recorder: (tag) => `sh -c 'echo ${tag} >> ${marker}; cat'`,
    git,
    repo(name, attributes) {
      const dir = join(root, name);
      mkdirSync(dir, { recursive: true });
      git(dir, "init", "-q", "-b", "main");
      writeFileSync(join(dir, "f"), "hello\n");
      if (attributes !== undefined) writeFileSync(join(dir, ".gitattributes"), attributes);
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", "first");
      return dir;
    },
    statDirty(file) {
      const past = new Date("2001-01-01T00:00:00Z");
      utimesSync(file, past, past);
    },
    tool(name, script) {
      const path = join(bin, name);
      writeFileSync(path, `#!/bin/sh\n${script}\n`);
      chmodSync(path, 0o755);
      return path;
    },
    ran: () => (existsSync(marker) ? readFileSync(marker, "utf8") : ""),
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}
