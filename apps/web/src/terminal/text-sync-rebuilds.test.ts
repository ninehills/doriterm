import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { swapGlobals, wtermDist } from "./wterm-gpu-fakes.ts";

/**
 * The installed (patched) @wterm/dom terminal rebuilds its hidden DOM text from the GPU-painted rows only rarely while
 * output keeps coming (#3664). Every rebuild replaces the nodes of each row the output changed (one per wide glyph for
 * Korean), and on Windows any UI Automation client makes the browser serialize them again, so a focused pane under a
 * Korean stream plus a spinner rebuilt every second and stuttered the whole machine. The text still comes current once
 * output goes quiet, and panes that go quiet together catch up a few per frame rather than all between two frames.
 */

const { WTerm } = (await import(join(wtermDist, "wterm.js"))) as {
  WTerm: { prototype: Record<"_scheduleTextSync", (this: object) => void> };
};

const FRAME_MS = 16;
const SPINNER_MS = 80;
const STREAM_MS = 60_000;
/** An agent's stream pauses between bursts: here 300 ms every 2 s. */
const BURST_MS = 2_000;
const PAUSE_MS = 300;
/** Quiet output, then the next frame. */
const SETTLE_MS = 400 + FRAME_MS;

let restore = (): void => {};
afterEach(() => restore());

/**
 * A clock, timers and animation frames the test advances by hand. A frame runs at the next 16 ms boundary, after every
 * timer already due: timers that come due together run back to back before it, as a browser runs ready tasks.
 * `frameWork` is how much of the clock was spent between each two frames.
 */
function fakeTime() {
  let now = 0;
  let nextId = 1;
  let sinceFrame = 0;
  const frameWork: number[] = [];
  const timers = new Map<number, { at: number; frame: boolean; run: () => void }>();
  const schedule = (at: number, frame: boolean, run: () => void): number => {
    const id = nextId++;
    timers.set(id, { at, frame, run });
    return id;
  };
  const advanceTo = (until: number): void => {
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= until)
        .toSorted((a, b) => a[1].at - b[1].at || Number(a[1].frame) - Number(b[1].frame))[0];
      if (due === undefined) break;
      timers.delete(due[0]);
      now = Math.max(now, due[1].at);
      if (due[1].frame) {
        frameWork.push(sinceFrame);
        sinceFrame = 0;
      }
      due[1].run();
    }
    now = Math.max(now, until);
  };
  restore = swapGlobals({
    performance: { now: () => now },
    setTimeout: (run: () => void, ms: number) => schedule(now + Math.max(0, ms), false, run),
    clearTimeout: (id: number) => timers.delete(id),
    requestAnimationFrame: (run: () => void) => schedule((Math.floor(now / FRAME_MS) + 1) * FRAME_MS, true, run),
    cancelAnimationFrame: (id: number) => timers.delete(id),
  });
  return {
    advanceTo,
    now: () => now,
    spend: (ms: number) => {
      now += ms;
      sinceFrame += ms;
    },
    frameWork: () => [...frameWork, sinceFrame],
  };
}

/** A terminal as `_scheduleTextSync` sees it: focused or not, counting its text rebuilds and when they ran. */
function terminal(focused: boolean, onSync: () => void = () => {}) {
  const rebuilds: number[] = [];
  const self = {
    _textStaleSince: null,
    _textSyncTimer: null,
    element: { contains: () => focused, ownerDocument: { activeElement: {} } },
    _syncText: () => {
      rebuilds.push(performance.now());
      onSync();
    },
  };
  return { schedule: () => WTerm.prototype["_scheduleTextSync"].call(self), rebuilds };
}

/**
 * A minute of an agent streaming Korean (a frame every 16 ms, each frame stale) in bursts, then quiet. With `spinner`,
 * a spinner keeps painting through the pauses. Each painted frame whose text is stale schedules a sync, as
 * `_renderFrame` does.
 */
function stream(focused: boolean, spinner: boolean): { rebuilds: number[]; quietAt: number } {
  const time = fakeTime();
  const pane = terminal(focused);
  for (let at = 0; at < STREAM_MS; at += FRAME_MS) {
    const paused = at % BURST_MS >= BURST_MS - PAUSE_MS;
    if (paused && !(spinner && at % SPINNER_MS < FRAME_MS)) continue;
    time.advanceTo(at);
    pane.schedule();
  }
  const quietAt = time.now();
  time.advanceTo(quietAt + 1_000);
  return { rebuilds: pane.rebuilds, quietAt };
}

test("a focused pane under a minute of Korean output and a spinner rebuilds its text at most once every 5 s", () => {
  const { rebuilds, quietAt } = stream(true, true);
  const midStream = rebuilds.filter((at) => at <= quietAt);
  expect(midStream.length).toBeLessThanOrEqual(STREAM_MS / 5_000);
  expect(midStream.length).toBeGreaterThan(0);
  // Once output goes quiet, the text comes current within the idle wait.
  const settled = rebuilds.filter((at) => at > quietAt);
  expect(settled).toHaveLength(1);
  expect((settled[0] ?? Infinity) - quietAt).toBeLessThanOrEqual(SETTLE_MS);
});

test("the pauses of a bursty stream are not taken for output going quiet", () => {
  const { rebuilds, quietAt } = stream(false, false);
  expect(rebuilds).toHaveLength(1);
  expect((rebuilds[0] ?? Infinity) - quietAt).toBeLessThanOrEqual(SETTLE_MS);
});

test("fifty panes whose output stops together catch up a few per frame, not all between two frames", () => {
  const time = fakeTime();
  // Each rebuild costs 3 ms.
  const panes = Array.from({ length: 50 }, () => terminal(false, () => time.spend(3)));
  for (let at = 0; at < 1_000; at += FRAME_MS) {
    time.advanceTo(at);
    for (const pane of panes) pane.schedule();
  }
  time.advanceTo(time.now() + 2_000);
  expect(panes.every((pane) => pane.rebuilds.length === 1)).toBe(true);
  // The frame budget is 8 ms; the rebuild that crosses it finishes.
  expect(Math.max(...time.frameWork())).toBeLessThanOrEqual(8 + 3);
});
