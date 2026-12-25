import { encodeCredit } from "@doriface/protocol";
import { HcConnectionClosedError } from "./errors.ts";

// Return a quarter of hc's 256 KiB window at a time. A channel that stays quiet for QUIET_MS gets the rest back.
// Holding less than a step never stalls the sender: it still has three quarters of its window.
const STEP = 64 * 1024;
// Above the host's 75 ms idle-output flush (#3572), so a stream that is still printing is not taken for a quiet one.
const QUIET_MS = 1_000;

export class CreditReturn {
  #pending = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  readonly #send: (frame: Uint8Array) => void;
  readonly #channel: number;

  constructor(channel: number, send: (frame: Uint8Array) => void) {
    this.#channel = channel;
    this.#send = send;
  }

  add(bytes: number): void {
    if (bytes === 0) return;
    this.#pending += bytes;
    clearTimeout(this.#timer);
    if (this.#pending >= STEP) this.#flush();
    else this.#timer = setTimeout(() => this.#flush(), QUIET_MS);
  }

  discard(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#pending = 0;
  }

  #flush(): void {
    const bytes = this.#pending;
    this.discard();
    try {
      this.#send(encodeCredit(this.#channel, bytes));
    } catch (error) {
      if (!(error instanceof HcConnectionClosedError)) throw error;
    }
  }
}
