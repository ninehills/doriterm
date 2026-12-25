import { expect, test } from "bun:test";
import { FIRST_PAINT_END, FIRST_PAINT_START } from "@doriface/client";
import { fromEndOf, holdFromEnd, type ReaderInput } from "./hold-view-from-end.ts";
import { OutputPacer } from "./output-pacer.ts";
import { bytes, KIB, manualFrames, manualTimers } from "./output-pacer.test-support.ts";

const noReader: ReaderInput = { onInput: () => () => undefined };

/**
 * A reattach held from the end on a real pacer: each byte written grows the scroller by a pixel, as a replay's rows
 * grow the terminal's history. The reader was following, so the hold must keep them at the end through every burst.
 */
function reattach() {
  const frames = manualFrames();
  const timers = manualTimers();
  const element = { scrollTop: 0, scrollHeight: 100, clientHeight: 100 };
  const pacer = new OutputPacer(
    (batch) => {
      element.scrollHeight += batch.byteLength;
    },
    frames.frame,
    timers.now,
    timers.timer,
  );
  const fromEnd = fromEndOf(element);
  const holder = holdFromEnd(element, pacer, fromEnd, noReader, frames.frame);
  pacer.replay({ srtt: () => 50, hold: () => undefined });
  const atEnd = (): boolean => element.scrollTop === element.scrollHeight - element.clientHeight;
  return { frames, timers, element, pacer, holder, atEnd };
}

test("a core's first paint in credit-limited bursts keeps the view at its end through the last burst, past an idle frame (#1363)", () => {
  const { frames, timers, pacer, atEnd } = reattach();
  pacer.push(FIRST_PAINT_START);
  pacer.push(bytes(256 * KIB));
  // The burst is written; its paint's frame runs with nothing queued: the pacer has no bytes left to write.
  frames.nextFrame();
  expect(atEnd()).toBe(true);
  // The core waits for credit: a frame passes with nothing arriving.
  timers.advance(16);
  frames.nextFrame();
  pacer.push(bytes(256 * KIB));
  frames.nextFrame();
  expect(atEnd()).toBe(true);
  pacer.push(bytes(64 * KIB));
  pacer.push(FIRST_PAINT_END);
  frames.nextFrame();
  expect(atEnd()).toBe(true);
  expect(frames.frames).toHaveLength(0);
});

test("a replay without a core paint, in bursts an idle frame apart, keeps the view at its end until its quiet window ends it (#1363)", () => {
  const { frames, timers, pacer, atEnd } = reattach();
  pacer.push(bytes(200 * KIB));
  frames.nextFrame();
  timers.advance(16);
  frames.nextFrame();
  pacer.push(bytes(200 * KIB));
  frames.nextFrame();
  expect(atEnd()).toBe(true);
  // The quiet window ends the replay; the release tells the hold once more and it places the reader, then lets go.
  timers.advance(500);
  frames.nextFrame();
  expect(atEnd()).toBe(true);
  expect(pacer.busy).toBe(false);
  expect(frames.frames).toHaveLength(0);
});
