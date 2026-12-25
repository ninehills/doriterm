import { afterEach, expect, jest, test } from "bun:test";
import { FrameBatcher } from "./frame-batcher.ts";
import { batchBytes, decodeBatch, encodeBatch, encodeData, MUX_HEADER_BYTES, RELAY_MESSAGE_CAP } from "./wire/index.ts";

afterEach(() => jest.useRealTimers());

function recording(windowMs?: number): { batcher: FrameBatcher; sent: Uint8Array[] } {
  const sent: Uint8Array[] = [];
  return { batcher: new FrameBatcher((message) => (sent.push(message), true), windowMs), sent };
}

/** A settled-recording no-op for pushes that do not assert on fate. */
const ignoreSettled = (): void => {};

test("frames pushed in one task leave as one BATCH at the end of it, and a lone frame leaves as it is", async () => {
  const { batcher, sent } = recording();
  const lone = encodeData(4, new Uint8Array([4]));
  const frames = [1, 2, 3].map((id) => encodeData(id, new Uint8Array([id])));
  for (const frame of frames) batcher.push(frame, ignoreSettled);
  expect(sent).toEqual([]);
  await Promise.resolve();
  expect(sent).toEqual([encodeBatch(frames)]);
  batcher.push(lone, ignoreSettled);
  await Promise.resolve();
  expect(sent).toEqual([encodeBatch(frames), lone]);
});

test("a frame that would take the BATCH over the message cap sends what is queued first", async () => {
  const { batcher, sent } = recording();
  const big = encodeData(1, new Uint8Array(RELAY_MESSAGE_CAP - batchBytes(2, 2 * MUX_HEADER_BYTES)));
  const small = encodeData(2, new Uint8Array(1));
  batcher.push(big, ignoreSettled);
  batcher.push(small, ignoreSettled);
  await Promise.resolve();
  expect(sent).toEqual([big, small]);
  expect(sent.every((message) => message.byteLength <= RELAY_MESSAGE_CAP)).toBe(true);
});

test("with a window, frames from separate tasks within it share one BATCH", async () => {
  jest.useFakeTimers();
  const { batcher, sent } = recording(5);
  const first = encodeData(1, new Uint8Array([1]));
  const second = encodeData(2, new Uint8Array([2]));
  batcher.push(first, ignoreSettled);
  await Promise.resolve();
  jest.advanceTimersByTime(4);
  batcher.push(second, ignoreSettled);
  expect(sent).toEqual([]);
  jest.advanceTimersByTime(1);
  expect(sent).toHaveLength(1);
  expect(decodeBatch((sent[0] ?? new Uint8Array()).subarray(MUX_HEADER_BYTES))).toEqual([first, second]);
});

test("flush sends at once and drop forgets the queue", async () => {
  const { batcher, sent } = recording();
  const frame = encodeData(1, new Uint8Array([1]));
  batcher.push(frame, ignoreSettled);
  batcher.flush();
  expect(sent).toEqual([frame]);
  batcher.push(frame, ignoreSettled);
  batcher.drop();
  await Promise.resolve();
  expect(sent).toEqual([frame]);
});

test("a flush whose socket refused tells every held frame's sender; a drop tells them they are lost", () => {
  const refusing = new FrameBatcher(() => false);
  const fates: string[] = [];
  refusing.push(encodeData(1, new Uint8Array([1])), (fate) => fates.push(fate));
  refusing.flush();
  refusing.drop();
  expect(fates).toEqual(["lost"]);

  const taking = new FrameBatcher(() => true);
  taking.push(encodeData(1, new Uint8Array([1])), (fate) => fates.push(fate));
  taking.drop();
  taking.push(encodeData(2, new Uint8Array([2])), (fate) => fates.push(fate));
  taking.flush();
  expect(fates).toEqual(["lost", "lost", "sent"]);
});
