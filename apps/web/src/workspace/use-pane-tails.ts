import type { HcConnection } from "@doriface/client";
import { useEffect, useRef, useState } from "react";
import { pollWhileVisible } from "../connection/poll-while-visible.ts";
import type { Session } from "./model.ts";

/** How many of a pane's last non-empty lines its cell on the space screen draws (P2: 4 to 8). */
export const TAIL_LINES = 8;

/** A shell reports no status when it prints, so a pane is read again this often while its screen is in view. */
const REFRESH_MS = 4000;

type Tails = ReadonlyMap<string, readonly string[]>;

const NO_TAILS: Tails = new Map();

/** The last non-empty lines of a screen's text, at most `TAIL_LINES`. */
export function tailOf(text: string): readonly string[] {
  const lines = text.split("\n");
  let end = lines.length;
  while (end > 0 && (lines[end - 1] ?? "").trimEnd() === "") end -= 1;
  // Only the lines a cell draws are trimmed: most of a screen never reaches it.
  return lines.slice(Math.max(0, end - TAIL_LINES), end).map((line) => line.trimEnd());
}

/** When a pane is worth reading again sooner than the refresh: its agent reported something new. */
const readKey = (terminal: Session): string =>
  [terminal.status?.state ?? "", terminal.status?.msg ?? "", terminal.status_ms ?? "", terminal.title ?? ""].join(
    "\u0000",
  );

const sameLines = (had: readonly string[] | undefined, lines: readonly string[]): boolean =>
  had !== undefined && had.length === lines.length && had.every((line, at) => line === lines[at]);

const keepOnly = (tails: Tails, inView: ReadonlySet<string>): Tails =>
  [...tails.keys()].every((address) => inView.has(address))
    ? tails
    : new Map([...tails].filter(([address]) => inView.has(address)));

interface Followed {
  key: string;
  shown: number;
}

interface TailReads {
  readonly readAll: () => void;
  readonly follow: (panes: readonly Session[], visible: boolean) => void;
  readonly close: () => void;
}

/**
 * Reads are numbered, so an answer that lands after a newer one (answers can come back out of order) never replaces
 * it, while one that lands first still shows until the newer comes; an answer for a pane no longer followed, or on a
 * closed connection, is dropped.
 */
function tailReads(connection: HcConnection, show: (change: (before: Tails) => Tails) => void): TailReads {
  const followed = new Map<string, Followed>();
  let asked = 0;
  let open = true;
  let first = true;
  const read = async (address: string): Promise<void> => {
    asked += 1;
    const mine = asked;
    let lines: readonly string[];
    try {
      lines = tailOf((await connection.call("terminal.read", { terminal: address, lines: 0 })).text);
    } catch {
      // A read that fails (a dropped link, a pane that just ended) leaves the cell as it was.
      return;
    }
    const pane = followed.get(address);
    if (!open || pane === undefined || mine <= pane.shown) return;
    pane.shown = mine;
    show((before) => (sameLines(before.get(address), lines) ? before : new Map(before).set(address, lines)));
  };
  return {
    readAll: () => {
      for (const address of followed.keys()) void read(address);
    },
    follow: (panes, visible) => {
      const gone = new Set(followed.keys());
      const fresh: string[] = [];
      for (const pane of panes) {
        gone.delete(pane.address);
        const key = readKey(pane);
        const had = followed.get(pane.address);
        if (had?.key === key) continue;
        // A pane followed anew takes no answer to a read asked before it came (it may have left and come back).
        if (had === undefined) followed.set(pane.address, { key, shown: asked });
        else had.key = key;
        fresh.push(pane.address);
      }
      for (const address of gone) followed.delete(address);
      // A reconnect to the same core keeps the lines on screen, so a connection's first follow also drops those of
      // panes that left meanwhile.
      if (gone.size > 0 || first) {
        const inView = new Set(followed.keys());
        show((before) => keepOnly(before, inView));
      }
      first = false;
      if (visible) for (const address of fresh) void read(address);
    },
    close: () => {
      open = false;
    },
  };
}

/**
 * The last lines of each live pane the space screen shows, read from its screen (`terminal.read`, the visible lines):
 * every pane when the screen opens and every few seconds while the page can be seen (and at once when it shows again),
 * and in between only a pane that joins or whose agent reports. A read that fails keeps the lines it had; a pane that
 * leaves takes its lines with it. A reconnect to the same core keeps the lines on screen until the new connection's
 * answers replace them (answers still on the way on the last connection are dropped); another core's starts with none.
 */
export function usePaneTails(connection: HcConnection, panes: readonly Session[]): Tails {
  const core = connection.hello.core.id;
  const [held, setHeld] = useState<{ readonly core: string; readonly tails: Tails }>(() => ({
    core,
    tails: NO_TAILS,
  }));
  const reads = useRef<TailReads | null>(null);
  useEffect(() => {
    setHeld((before) => (before.core === core ? before : { core, tails: NO_TAILS }));
    const now = tailReads(connection, (change) =>
      setHeld((before) => {
        const tails = change(before.tails);
        return tails === before.tails ? before : { core, tails };
      }),
    );
    reads.current = now;
    const stop = pollWhileVisible(now.readAll, REFRESH_MS);
    return () => {
      stop();
      now.close();
    };
  }, [connection, core]);
  // After every render: `panes` is a new list each time, and following it reads only what changed.
  useEffect(() => {
    reads.current?.follow(panes, document.visibilityState !== "hidden");
  });
  // The first render on another core's connection already shows none of the last core's lines.
  return held.core === core ? held.tails : NO_TAILS;
}
