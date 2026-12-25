import type { ByteLink } from "@doriface/crypto";
import { coreOf } from "./hc-core.ts";

/** A hello reply is a few hundred bytes: a line that sent this much without one carries none. */
const MAX_HELLO_BYTES = 64 * 1024;

/**
 * The line as its caller sees it, reading on the side the member's reply that names a core: the answer to herdr's hello
 * probe, which herdr compares with its list to answer `already_added` (#1735). It reads only through the caller's
 * own first listener, so bytes the link held before anyone listened reach the caller whole; it stops at the first core
 * or past MAX_HELLO_BYTES.
 */
export function tapHelloCore(link: ByteLink, onCore: (coreId: string) => void): ByteLink {
  const decoder = new TextDecoder();
  let pending = "";
  let read = 0;
  let reading = true;
  let tapped = false;
  const feed = (bytes: Uint8Array): void => {
    read += bytes.byteLength;
    pending += decoder.decode(bytes, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const core = coreOf(line);
      if (core !== undefined) {
        reading = false;
        return onCore(core.id);
      }
    }
    if (read > MAX_HELLO_BYTES) reading = false;
  };
  return {
    send: (bytes) => link.send(bytes),
    onClose: (listener) => link.onClose(listener),
    close: (code, reason) => link.close(code, reason),
    ...(link.availableWindow === undefined ? {} : { availableWindow: () => link.availableWindow?.() }),
    onData(listener) {
      if (tapped) return link.onData(listener);
      tapped = true;
      return link.onData((bytes) => {
        if (reading) feed(bytes);
        listener(bytes);
      });
    },
  };
}
