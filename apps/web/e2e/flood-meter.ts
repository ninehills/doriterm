import { FrameDecoder, FrameKind, readCredit, type Frame } from "@doriface/protocol";

/** Each direction starts with an unframed hello line. Neither it nor an hc frame need end at a socket boundary. */
function reader(count: (frame: Frame) => void) {
  const decoder = new FrameDecoder();
  let hello = true;
  return (chunk: string) => {
    if (hello) {
      const end = chunk.indexOf("\n");
      if (end < 0) return;
      hello = false;
      chunk = chunk.slice(end + 1);
    }
    for (const frame of decoder.push(Buffer.from(chunk, "latin1"))) count(frame);
  };
}

/** Follow the largest DATA stream and only its matching CREDIT, even when two sockets reuse a channel number. */
export function floodMeter() {
  let largest = { channel: -1, data: 0, credit: 0 };
  const observe = () => {
    const streams = new Map<number, typeof largest>();
    function stream(channel: number) {
      let entry = streams.get(channel);
      if (!entry) {
        entry = { channel, data: 0, credit: 0 };
        streams.set(channel, entry);
      }
      return entry;
    }
    return {
      received: reader(({ channel, kind, payload }) => {
        if (kind !== FrameKind.Data) return;
        const entry = stream(channel);
        entry.data += payload.byteLength;
        if (entry.data > largest.data) largest = entry;
      }),
      sent: reader(({ channel, kind, payload }) => {
        if (kind === FrameKind.Credit) stream(channel).credit += readCredit(payload);
      }),
    };
  };
  // The window assertion compares two snapshots, not two references to a changing counter.
  return { observe, flow: () => ({ ...largest }) };
}
