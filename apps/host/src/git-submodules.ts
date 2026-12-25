import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { GIT_TIMED_OUT, type ReadGit } from "./git-run.ts";

/** Beyond this many populated submodule repositories, a read stops collecting them (and leaves their contents out). */
export const SUBMODULE_REPOS_MAX = 64;

/** A work tree's index file: `.git/index`, or the index of the git dir a `.git` file points at (worktrees, submodules). */
function indexOf(repo: string): string | undefined {
  const dotGit = join(repo, ".git");
  try {
    if (statSync(dotGit).isDirectory()) return join(dotGit, "index");
    const pointer = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
    if (pointer === undefined) return undefined;
    return join(isAbsolute(pointer) ? pointer : resolve(repo, pointer), "index");
  } catch {
    return undefined;
  }
}

/** Each repository's gitlinks that are checked out, keyed by the index they were read from. */
const known = new Map<string, { readonly stamp: string; readonly paths: readonly string[] }>();
/** More repositories than terminals ever sit in at once: past it the cache starts over. */
const KNOWN_MAX = 1_024;

/**
 * The paths of `repo`'s checked-out submodules, from its index: a gitlink whose directory holds a `.git`. Undefined when
 * git could not list the index. An index this cannot locate is listed every time instead of being remembered.
 */
async function checkedOut(repo: string, read: ReadGit): Promise<readonly string[] | undefined | typeof GIT_TIMED_OUT> {
  const index = indexOf(repo);
  const stats = index === undefined ? undefined : statSync(index, { bigint: true, throwIfNoEntry: false });
  const stamp = stats === undefined ? undefined : `${index}:${stats.size}:${stats.mtimeNs}`;
  const cached = known.get(repo);
  if (stamp !== undefined && cached?.stamp === stamp) return cached.paths;
  const listed = await read(repo, ["ls-files", "--stage", "-z"]);
  if (listed === GIT_TIMED_OUT) return listed;
  if (listed.code !== 0) return undefined;
  const paths: string[] = [];
  for (const entry of listed.out.split("\0")) {
    const tab = entry.indexOf("\t");
    if (!entry.startsWith("160000 ") || tab === -1) continue;
    const path = join(repo, entry.slice(tab + 1));
    if (existsSync(join(path, ".git"))) paths.push(path);
  }
  if (stamp !== undefined) {
    if (known.size >= KNOWN_MAX) known.clear();
    known.set(repo, { stamp, paths });
  }
  return paths;
}

export interface Submodules {
  /** Every populated submodule repository below the top, at any depth, up to the cap. */
  readonly repos: readonly string[];
  /** True when more than `SUBMODULE_REPOS_MAX` were found: the rest were not read. */
  readonly capped: boolean;
}

/** The populated submodule repositories under `top`, as `git status` recurses into them; undefined when not known. */
export async function populatedSubmodules(
  top: string,
  read: ReadGit,
): Promise<Submodules | undefined | typeof GIT_TIMED_OUT> {
  const repos: string[] = [];
  const pending = [top];
  for (let repo = pending.shift(); repo !== undefined; repo = pending.shift()) {
    // oxlint-disable-next-line no-await-in-loop -- a submodule's own submodules are known only once it is read
    const paths = await checkedOut(repo, read);
    if (paths === GIT_TIMED_OUT || paths === undefined) return paths;
    for (const path of paths) {
      if (repos.length === SUBMODULE_REPOS_MAX) return { repos, capped: true };
      repos.push(path);
      pending.push(path);
    }
  }
  return { repos, capped: false };
}
