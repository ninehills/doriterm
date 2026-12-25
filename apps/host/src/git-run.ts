export const GIT_TIMEOUT_MS = 5_000;

/** What `RunGit` returns for a `git` that was killed at the timeout, unlike one that exited non-zero. */
export const GIT_TIMED_OUT: unique symbol = Symbol("git timed out");

/** One `-c key=value` a read passes to git: command-line scope, above every config file. */
export type GitConfigOverride = readonly [key: string, value: string];

export type GitEnv = Readonly<Record<string, string | undefined>>;

/**
 * Runs `git` in a directory with `config` set on its command line, and returns what it printed, `GIT_TIMED_OUT` when it
 * was killed for being too slow, or undefined when it exited non-zero (not a repository, the directory is gone).
 */
export type RunGit = (
  dir: string,
  args: readonly string[],
  config?: readonly GitConfigOverride[],
) => Promise<string | undefined | typeof GIT_TIMED_OUT>;

/**
 * Where each override goes: `-c key=value`, or, for a key `-c` cannot carry (git splits `-c` at its first "="), the
 * GIT_CONFIG_COUNT variables after any the environment already sets (git 2.31 and later read them).
 */
function placeOverrides(config: readonly GitConfigOverride[], env: GitEnv): { args: string[]; env: GitEnv } {
  const args: string[] = [];
  const extra: Record<string, string> = {};
  let count = Number(env["GIT_CONFIG_COUNT"] ?? 0) || 0;
  for (const [key, value] of config) {
    if (!key.includes("=")) {
      args.push("-c", `${key}=${value}`);
      continue;
    }
    extra[`GIT_CONFIG_KEY_${count}`] = key;
    extra[`GIT_CONFIG_VALUE_${count}`] = value;
    count += 1;
  }
  return { args, env: count === 0 ? {} : { ...extra, GIT_CONFIG_COUNT: String(count) } };
}

/** What git printed and its exit code, for a caller that tells "nothing matched" (1) from a failure. */
export interface GitAnswer {
  readonly code: number;
  readonly out: string;
}

/** Runs `git` in a directory and returns its answer, or `GIT_TIMED_OUT` when it was killed for being too slow. */
export type ReadGit = (dir: string, args: readonly string[]) => Promise<GitAnswer | typeof GIT_TIMED_OUT>;

/**
 * Starts git with `config` and kills it after `timeoutMs`. Reads only: no optional locks (status would otherwise
 * refresh the index and take its lock under the user's feet), no fsmonitor, which a repository's own config can point
 * at a program of its choosing, and no transport, so nothing a read does can reach out to a remote.
 */
async function answer(
  timeoutMs: number,
  env: GitEnv,
  dir: string,
  args: readonly string[],
  config: readonly GitConfigOverride[],
): Promise<GitAnswer | typeof GIT_TIMED_OUT> {
  const placed = placeOverrides(config, env);
  const base = ["git", "-C", dir, "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "protocol.allow=never"];
  const child = Bun.spawn([...base, ...placed.args, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    env: { ...env, ...placed.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, timeoutMs);
  try {
    const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return timedOut ? GIT_TIMED_OUT : { code, out };
  } finally {
    clearTimeout(timer);
  }
}

/** A `ReadGit` that kills git after `timeoutMs`, starting it with `env`. */
export const gitReader =
  (timeoutMs: number = GIT_TIMEOUT_MS, env: GitEnv = process.env): ReadGit =>
  (dir, args) =>
    answer(timeoutMs, env, dir, args, []);

/** A `RunGit` that kills git after `timeoutMs`, starting it with `env`; any non-zero exit is undefined. */
export const gitRunner =
  (timeoutMs: number = GIT_TIMEOUT_MS, env: GitEnv = process.env): RunGit =>
  async (dir, args, config = []) => {
    const got = await answer(timeoutMs, env, dir, args, config);
    if (got === GIT_TIMED_OUT) return got;
    return got.code === 0 ? got.out : undefined;
  };

export const runGit: RunGit = gitRunner();
