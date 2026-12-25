import { expect, test } from "bun:test";
import { encodeCredit, encodeFrame, FrameKind, HEADER_BYTES } from "@doriface/protocol";
import { floodMeter } from "./flood-meter.ts";

const wire = (...frames: Uint8Array[]) => Buffer.concat(frames).toString("latin1");
const data = (channel: number, size: number) => encodeFrame(channel, FrameKind.Data, new Uint8Array(size));
const hello = '{"framed":true}\n';

test("every split header and payload counts DATA and CREDIT exactly once, only when complete", () => {
  // The trace in #3879 cuts three bytes into this header. Reading the tail as a header invents channel 1769472.
  const payload = new Uint8Array(27);
  payload.set(new TextEncoder().encode("flood-"));
  const frame = wire(encodeFrame(2, FrameKind.Data, payload));
  const credit = wire(encodeCredit(2, 256 * 1024));
  for (let cut = 1; cut < HEADER_BYTES + payload.length; cut++) {
    const meter = floodMeter();
    const socket = meter.observe();
    socket.received(hello.slice(0, 3));
    socket.received(hello.slice(3) + wire(data(2, 1)) + frame.slice(0, cut));
    expect(meter.flow()).toEqual({ channel: 2, data: 1, credit: 0 });
    const creditCut = 1 + ((cut - 1) % (credit.length - 1));
    socket.sent(hello + credit.slice(0, creditCut));
    socket.received(frame.slice(cut) + wire(data(2, 8), data(2, 3)));
    const before = meter.flow();
    socket.sent(credit.slice(creditCut));
    expect(before).toEqual({ channel: 2, data: 39, credit: 0 });
    expect(meter.flow()).toEqual({ channel: 2, data: 39, credit: 256 * 1024 });
  }
});

test("an incomplete tail cannot win; counts stay with the leading stream on its own socket", () => {
  const meter = floodMeter();
  const first = meter.observe();
  const second = meter.observe();
  first.received(hello + wire(data(1, 3), data(2, 7)) + wire(data(3, 1024)).slice(0, HEADER_BYTES + 1));
  first.sent(hello + wire(encodeCredit(1, 99), encodeCredit(2, 6), data(2, 64)));
  second.received(hello + wire(data(2, 4), encodeCredit(2, 200)));
  second.sent(hello + wire(encodeCredit(2, 2)));
  expect(meter.flow()).toEqual({ channel: 2, data: 7, credit: 6 });
  second.received(wire(data(2, 5)));
  expect(meter.flow()).toEqual({ channel: 2, data: 9, credit: 2 });
});
