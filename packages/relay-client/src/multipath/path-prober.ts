import { keepAlive } from "../flow-control.ts";
import { CloseSignal, Inbox } from "../inbox.ts";
import {
  type ByteLink,
  type CloseListener,
  type DataListener,
  LinkClosedError,
  RelayCloseError,
  type Unsubscribe,
} from "../link.ts";
import { closeSocket, isOpen } from "../socket.ts";
import { CloseCode, PING, PING_INTERVAL_MS, PONG } from "../wire/index.ts";
import type { DirectCandidate, DirectEndpointKind } from "./endpoint-classifier.ts";

export const DIRECT_SUBPROTOCOL = "doriface.v1";
const ABNORMAL_CLOSURE = 1006;

export type OpenDirectSocket = (url: string, signal: AbortSignal) => WebSocket | Promise<WebSocket>;

export interface ProbeCandidateOptions {
  readonly candidate: DirectCandidate;
  readonly openDirect: OpenDirectSocket;
  readonly pingCount: number;
  readonly pingIntervalMs: number;
  readonly timeoutMs: number;
  readonly keepaliveIntervalMs?: number;
  readonly signal?: AbortSignal;
}

export interface ProbeResult {
  readonly link: ByteLink;
  readonly url: string;
  readonly kind: DirectEndpointKind;
  readonly rttMs: number;
}

export class DirectSocketLink implements ByteLink {
  readonly #ws: WebSocket;
  readonly #inbox: Inbox;
  readonly #closed = new CloseSignal();
  readonly #stopPings: () => void;
  #closeCode: number | undefined;

  constructor(ws: WebSocket, pingIntervalMs = PING_INTERVAL_MS) {
    this.#ws = ws;
    ws.binaryType = "arraybuffer";
    this.#inbox = new Inbox((error) => this.#shut(CloseCode.InternalError, "data listener failed", error));
    this.#stopPings = keepAlive(ws, pingIntervalMs);
    ws.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (event.data === PONG) return;
      if (event.data instanceof ArrayBuffer) {
        this.#inbox.push(new Uint8Array(event.data));
        return;
      }
      if (event.data instanceof Uint8Array) {
        this.#inbox.push(event.data);
        return;
      }
      this.#shut(CloseCode.UnsupportedData, "binary messages only");
    });
    ws.addEventListener("close", (event: CloseEvent) => this.#finish(event.code, event.reason));
    if (!isOpen(ws)) {
      this.#finish(ABNORMAL_CLOSURE, "socket is not open");
    }
  }

  get closeCode(): number | undefined {
    return this.#closeCode;
  }

  send(bytes: Uint8Array): void {
    if (this.#closed.fired || !isOpen(this.#ws)) throw new LinkClosedError("direct socket is closed");
    this.#ws.send(bytes);
  }

  onData(listener: DataListener): Unsubscribe {
    return this.#inbox.add(listener);
  }

  onClose(listener: CloseListener): Unsubscribe {
    return this.#closed.add(listener);
  }

  close(code: number = CloseCode.Normal, reason = ""): void {
    this.#shut(code, reason);
  }

  #shut(code: number, reason: string, cause?: unknown): void {
    if (isOpen(this.#ws)) closeSocket(this.#ws, code, reason);
    this.#finish(code, reason, cause);
  }

  #finish(code: number, reason: string, cause?: unknown): void {
    if (this.#closed.fired) return;
    this.#stopPings();
    this.#closeCode = code;
    this.#inbox.clear();
    this.#closed.fire(code === CloseCode.Normal ? undefined : new RelayCloseError(code, reason, { cause }));
  }
}

function waitSocketOpen(ws: WebSocket, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (isOpen(ws)) return Promise.resolve(true);
  if (ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) return Promise.resolve(false);
  return new Promise((resolve) => {
    const done = (ok: boolean): void => {
      ws.removeEventListener("open", onOpen);
      ws.removeEventListener("close", onFail);
      ws.removeEventListener("error", onFail);
      signal.removeEventListener("abort", onFail);
      resolve(ok);
    };
    const onOpen = (): void => done(true);
    const onFail = (): void => done(false);
    ws.addEventListener("open", onOpen, { once: true });
    ws.addEventListener("close", onFail, { once: true });
    ws.addEventListener("error", onFail, { once: true });
    signal.addEventListener("abort", onFail, { once: true });
  });
}

function waitGap(ws: WebSocket, delayMs: number, signal: AbortSignal): Promise<boolean> {
  if (delayMs <= 0) return Promise.resolve(!signal.aborted && isOpen(ws));
  if (signal.aborted || !isOpen(ws)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const done = (ok: boolean): void => {
      clearTimeout(timer);
      ws.removeEventListener("close", onFail);
      ws.removeEventListener("error", onFail);
      signal.removeEventListener("abort", onFail);
      resolve(ok);
    };
    const onFail = (): void => done(false);
    const timer = setTimeout(() => done(true), delayMs);
    ws.addEventListener("close", onFail, { once: true });
    ws.addEventListener("error", onFail, { once: true });
    signal.addEventListener("abort", onFail, { once: true });
  });
}

function pingOnce(ws: WebSocket, signal: AbortSignal): Promise<number | undefined> {
  if (signal.aborted || !isOpen(ws)) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const start = performance.now();
    const done = (rtt: number | undefined): void => {
      ws.removeEventListener("message", onMessage);
      ws.removeEventListener("close", onFail);
      ws.removeEventListener("error", onFail);
      signal.removeEventListener("abort", onFail);
      resolve(rtt);
    };
    const onMessage = (event: MessageEvent<unknown>): void => {
      if (event.data === PONG) done(Math.max(0, performance.now() - start));
      else done(undefined);
    };
    const onFail = (): void => done(undefined);
    ws.addEventListener("message", onMessage);
    ws.addEventListener("close", onFail, { once: true });
    ws.addEventListener("error", onFail, { once: true });
    signal.addEventListener("abort", onFail, { once: true });
    try {
      ws.send(PING);
    } catch {
      done(undefined);
    }
  });
}

function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function closeQuietly(ws: WebSocket | undefined): void {
  if (ws === undefined) return;
  if (ws.readyState === WebSocket.CONNECTING || isOpen(ws)) {
    try {
      closeSocket(ws, CloseCode.Normal, "probe closed");
    } catch {
      // Socket already closing or closed.
    }
  }
}

async function samplePings(
  ws: WebSocket,
  remaining: number,
  pingIntervalMs: number,
  signal: AbortSignal,
  samples: number[],
): Promise<boolean> {
  if (remaining === 0) return true;
  if (samples.length > 0 && !(await waitGap(ws, pingIntervalMs, signal))) return false;
  const rtt = await pingOnce(ws, signal);
  if (rtt === undefined) return false;
  samples.push(rtt);
  return samplePings(ws, remaining - 1, pingIntervalMs, signal, samples);
}

export async function probeDirectCandidate(options: ProbeCandidateOptions): Promise<ProbeResult | undefined> {
  if (options.pingCount < 1 || !Number.isInteger(options.pingCount)) {
    throw new RangeError(`pingCount must be a positive integer, got ${options.pingCount}`);
  }
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
    throw new RangeError(`timeoutMs must be positive, got ${options.timeoutMs}`);
  }
  if (!Number.isFinite(options.pingIntervalMs) || options.pingIntervalMs < 0) {
    throw new RangeError(`pingIntervalMs must be non-negative, got ${options.pingIntervalMs}`);
  }
  if (options.signal?.aborted === true) return undefined;

  const controller = new AbortController();
  const onParentAbort = (): void => controller.abort();
  options.signal?.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);

  let ws: WebSocket | undefined;
  try {
    ws = await options.openDirect(options.candidate.url, controller.signal);
    if (controller.signal.aborted || !(await waitSocketOpen(ws, controller.signal))) {
      closeQuietly(ws);
      return undefined;
    }
    const samples: number[] = [];
    if (!(await samplePings(ws, options.pingCount, options.pingIntervalMs, controller.signal, samples))) {
      closeQuietly(ws);
      return undefined;
    }
    if (controller.signal.aborted || !isOpen(ws)) {
      closeQuietly(ws);
      return undefined;
    }
    const link = new DirectSocketLink(ws, options.keepaliveIntervalMs ?? PING_INTERVAL_MS);
    return {
      link,
      url: options.candidate.url,
      kind: options.candidate.kind,
      rttMs: median(samples),
    };
  } catch {
    closeQuietly(ws);
    return undefined;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onParentAbort);
  }
}
