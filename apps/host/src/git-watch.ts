import { existsSync } from "node:fs";
import { watch } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";

/**
 * How long a watched directory goes unread at most. A watch that misses a change (a network or cloud-synced folder
 * whose notifications are lost, a git config outside the repository) shows it within this long rather than never.
 */
export const REREAD_MS = 60_000;

/** One path to watch, with or without everything below it. */
export interface WatchTarget {
  readonly path: string;
  readonly recursive: boolean;
}

interface Handle {
  close(): void;
  /** False once the watch ended by itself (its directory went away, the platform gave up on it). */
  readonly alive: boolean;
}

/** Calls `changed` on any change at `target`, and once more when the watch ends by itself; undefined where it cannot watch. */
export type WatchPath = (target: WatchTarget, changed: () => void) => Handle | undefined;

/**
 * Watches with the platform's own recursive notifications, where it has them: Windows (ReadDirectoryChangesW) and macOS
 * (FSEvents) watch a whole tree with one handle. Linux has none (a recursive watch there is one inotify watch per
 * directory, more costly than the reads it saves in a large checkout), so its repositories are read every tick.
 */
export const watchPath: WatchPath = (target, changed) => {
  if (target.recursive && process.platform !== "win32" && process.platform !== "darwin") return undefined;
  if (!existsSync(target.path)) return undefined;
  const stop = new AbortController();
  const handle = { alive: true, close: () => stop.abort() };
  void (async () => {
    try {
      const events = watch(target.path, { recursive: target.recursive, persistent: false, signal: stop.signal });
      for await (const _ of events) changed();
    } catch {
      // Aborted by close, or the watch failed: either way it watches no more.
    }
    if (stop.signal.aborted) return;
    handle.alive = false;
    changed();
  })();
  return handle;
};

/** Where a directory's facts come from: its repository's work tree and common git directory, or no repository. */
export type GitPlace = { readonly top: string; readonly common: string | null } | "no repository";

const inside = (path: string, parent: string): boolean => {
  const rel = relative(parent, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** The paths that hold everything a read of `dir` at `place` looks at, none inside another. */
export function watchTargets(dir: string, place: GitPlace): WatchTarget[] {
  // A directory in no repository becomes one when a `.git` appears in it.
  if (place === "no repository") return [{ path: dir, recursive: false }];
  const { top, common } = place;
  const paths = common === null || inside(common, top) ? [top] : inside(top, common) ? [common] : [top, common];
  return paths.map((path) => ({ path, recursive: true }));
}

interface Watched {
  readonly key: string;
  readonly handles: Handle[];
  /** Something changed since the last read began, or a handle broke. */
  changed: boolean;
  readAt: number;
}

/**
 * Which directories a git-facts tick reads (#3664). Starting git in every directory every 5 s costs Windows a process
 * start (and an antivirus scan) per read whether anything changed or not: a directory whose repository is watched is
 * read again only once something in it changed, or after REREAD_MS. One that cannot be watched is read every tick.
 */
export class GitWatches {
  readonly #dirs = new Map<string, Watched>();
  readonly #watch: WatchPath;

  constructor(watchFn: WatchPath = watchPath) {
    this.#watch = watchFn;
  }

  /** Whether to read `dir` this tick. A read it says yes to begins now: a change from here on is read next tick. */
  take(dir: string, now: number): boolean {
    const watched = this.#dirs.get(dir);
    if (watched === undefined || watched.handles.length === 0 || watched.handles.some((handle) => !handle.alive))
      return true;
    if (!watched.changed && now - watched.readAt < REREAD_MS) return false;
    watched.changed = false;
    return true;
  }

  /**
   * `dir` was read at `now` and found at `place`; undefined when the read could not tell (it timed out), so it is read
   * again next tick. A directory watched for the first time, or at new paths, is also read once more next tick: a change
   * between its read and the watch opening would otherwise wait for REREAD_MS.
   */
  read(dir: string, place: GitPlace | undefined, now: number): void {
    const watched = this.#dirs.get(dir);
    if (place === undefined) {
      if (watched !== undefined) watched.changed = true;
      return;
    }
    const targets = watchTargets(dir, place);
    const key = JSON.stringify(targets);
    if (watched !== undefined && watched.key === key && watched.handles.every((handle) => handle.alive)) {
      watched.readAt = now;
      return;
    }
    this.#close(dir);
    const entry: Watched = { key, handles: [], changed: true, readAt: now };
    for (const target of targets) {
      const handle = this.#watch(target, () => {
        entry.changed = true;
      });
      if (handle === undefined) {
        for (const opened of entry.handles) opened.close();
        entry.handles.length = 0;
        break;
      }
      entry.handles.push(handle);
    }
    this.#dirs.set(dir, entry);
  }

  /** Stops watching every directory not in `dirs`. */
  keep(dirs: readonly string[]): void {
    for (const dir of this.#dirs.keys()) if (!dirs.includes(dir)) this.#close(dir);
  }

  close(): void {
    for (const dir of this.#dirs.keys()) this.#close(dir);
  }

  #close(dir: string): void {
    for (const handle of this.#dirs.get(dir)?.handles ?? []) handle.close();
    this.#dirs.delete(dir);
  }
}
