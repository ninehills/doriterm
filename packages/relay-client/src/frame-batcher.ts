import { batchBytes, encodeBatch, RELAY_MESSAGE_CAP } from "./wire/index.ts";

/** What became of a frame the batcher held: it left on the socket, or it never will. */
export type FrameFate = "sent" | "lost";
/** Tells a frame's sender whether the socket took what it queued; a lost frame must fail its send. */
export type FrameSettled = (fate: FrameFate) => void;

interface Held {
  readonly frame: Uint8Array<ArrayBuffer>;
  readonly settled: FrameSettled;
}

/**
 * Coalesces an uplink's outgoing mux frames (contract v1.13, `?batch=1`): frames pushed within one window leave as a
 * single BATCH message, in push order, never over {@link RELAY_MESSAGE_CAP}. A window that holds one frame sends it as
 * it is, so a lone frame costs no extra bytes. `windowMs` 0 flushes at the end of the current task (a microtask).
 *
 * Each held frame owns its settlement: a flush tells every sender whether the socket took the message, and a drop
 * (the socket the frames were for is gone) fails them, so a send never reports success for bytes the socket lost.
 */
export class FrameBatcher {
  readonly #send: (message: Uint8Array<ArrayBuffer>) => boolean;
  readonly #windowMs: number;
  #frames: Held[] = [];
  #frameBytes = 0;
  #scheduled = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(send: (message: Uint8Array<ArrayBuffer>) => boolean, windowMs = 0) {
    this.#send = send;
    this.#windowMs = windowMs;
  }

  push(frame: Uint8Array<ArrayBuffer>, settled: FrameSettled): void {
    if (batchBytes(this.#frames.length + 1, this.#frameBytes + frame.byteLength) > RELAY_MESSAGE_CAP) this.flush();
    this.#frames.push({ frame, settled });
    this.#frameBytes += frame.byteLength;
    if (this.#scheduled) return;
    this.#scheduled = true;
    if (this.#windowMs > 0) this.#timer = setTimeout(() => this.flush(), this.#windowMs);
    else queueMicrotask(() => this.flush());
  }

  /** Sends what is queued now; the uplink calls it before closing a socket it still owns. */
  flush(): void {
    this.#reset();
    const frames = this.#frames;
    this.#frames = [];
    this.#frameBytes = 0;
    const [only] = frames;
    if (only === undefined) return;
    const fate = this.#send(frames.length === 1 ? only.frame : encodeBatch(frames.map((held) => held.frame)))
      ? "sent"
      : "lost";
    for (const held of frames) held.settled(fate);
  }

  /** Forgets what is queued: the socket it was for is gone. Every held frame's sender is told it was lost. */
  drop(): void {
    this.#reset();
    const frames = this.#frames;
    this.#frames = [];
    this.#frameBytes = 0;
    for (const held of frames) held.settled("lost");
  }

  #reset(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#scheduled = false;
  }
}
