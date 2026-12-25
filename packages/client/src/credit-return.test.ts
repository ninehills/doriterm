import { afterEach, describe, expect, jest, test } from "bun:test";
import { readCredit, FrameDecoder } from "@doriface/protocol";
import { CreditReturn } from "./credit-return.ts";

const CHANNEL = 3;

function returned(): { readonly credit: CreditReturn; readonly sent: () => number[] } {
  const frames: Uint8Array[] = [];
  const credit = new CreditReturn(CHANNEL, (frame) => frames.push(frame));
  const sent = () => frames.flatMap((frame) => new FrameDecoder().push(frame)).map((f) => readCredit(f.payload));
  return { credit, sent };
}

afterEach(() => jest.useRealTimers());

describe("CreditReturn (#2398)", () => {
  test("a stream that keeps trickling returns nothing until it goes quiet, then one credit for all of it", () => {
    jest.useFakeTimers();
    const { credit, sent } = returned();
    for (let tick = 0; tick < 20; tick++) {
      credit.add(150);
      jest.advanceTimersByTime(200);
    }
    expect(sent()).toEqual([]);
    jest.advanceTimersByTime(800);
    expect(sent()).toEqual([20 * 150]);
  });

  test("a full step goes back at once, mid-trickle", () => {
    jest.useFakeTimers();
    const { credit, sent } = returned();
    credit.add(1000);
    jest.advanceTimersByTime(50);
    credit.add(64 * 1024 - 1000);
    expect(sent()).toEqual([64 * 1024]);
    jest.advanceTimersByTime(1000);
    expect(sent()).toEqual([64 * 1024]);
  });
});
