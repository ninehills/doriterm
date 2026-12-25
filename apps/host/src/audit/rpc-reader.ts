import { FrameKind, HEADER_BYTES, MAX_PAYLOAD_BYTES, RPC_CHANNEL } from "@doriface/protocol";
import { joined, type Rpc, rpcOf } from "../rpc-lines.ts";

const LF = 0x0a;

/**
 * The JSON-RPC messages of one direction of a core connection, read as they pass: plain lines until the line that
 * switches the connection to frames, then the data frames of channel 0. Terminal streams are skipped by length, never
 * copied. A stream this cannot read (a line that is not JSON, a frame no core would take) stops the reading for good,
 * and `failed` says so: the bytes themselves are never touched.
 */
export class RpcReader {
  readonly #switches: (line: Rpc) => boolean;
  #mode: "lines" | "frames" | "off" = "lines";
  #line: Uint8Array = new Uint8Array(0);
  #head: Uint8Array = new Uint8Array(0);
  #skip = 0;
  #collecting: Uint8Array[] | undefined;
  #need = 0;
  #total = 0;

  /** `switches` names the plain line after which the connection is frames (a framed hello, or its reply). */
  constructor(switches: (line: Rpc) => boolean) {
    this.#switches = switches;
  }

  get failed(): boolean {
    return this.#mode === "off";
  }

  /** The messages `bytes` completes; `wanted` is asked before a whole frame is parsed, so unwanted ones cost no parse. */
  read(bytes: Uint8Array, wanted: () => boolean = () => true): Rpc[] {
    const out: Rpc[] = [];
    let at = 0;
    if (this.#mode === "lines") at = this.#lines(bytes, out);
    if (this.#mode === "frames") this.#frames(bytes, at, out, wanted);
    return out;
  }

  #lines(bytes: Uint8Array, out: Rpc[]): number {
    const before = this.#line.byteLength;
    const buffer = joined(this.#line, bytes);
    let start = 0;
    for (;;) {
      const end = buffer.indexOf(LF, start);
      if (end === -1) break;
      const line = rpcOf(buffer.subarray(start, end));
      start = end + 1;
      if (line === undefined) return this.#stop();
      out.push(line);
      if (this.#switches(line)) {
        this.#mode = "frames";
        this.#line = new Uint8Array(0);
        return start - before;
      }
    }
    this.#line = buffer.slice(start);
    if (this.#line.byteLength > MAX_PAYLOAD_BYTES) this.#stop();
    return bytes.byteLength;
  }

  #frames(bytes: Uint8Array, from: number, out: Rpc[], wanted: () => boolean): void {
    let at = from;
    while (at < bytes.byteLength) {
      if (this.#skip > 0) {
        const take = Math.min(this.#skip, bytes.byteLength - at);
        this.#skip -= take;
        at += take;
      } else if (this.#collecting !== undefined) {
        const take = Math.min(this.#need, bytes.byteLength - at);
        this.#collecting.push(bytes.slice(at, at + take));
        this.#need -= take;
        at += take;
        if (this.#need === 0) this.#payload(out, wanted);
      } else {
        const take = Math.min(HEADER_BYTES - this.#head.byteLength, bytes.byteLength - at);
        this.#head = joined(this.#head, bytes.slice(at, at + take));
        at += take;
        if (this.#head.byteLength === HEADER_BYTES && !this.#header()) return;
      }
    }
  }

  #header(): boolean {
    const view = new DataView(this.#head.buffer, this.#head.byteOffset, HEADER_BYTES);
    const length = view.getUint32(5, true);
    const rpc = view.getUint32(0, true) === RPC_CHANNEL && view.getUint8(4) === FrameKind.Data;
    this.#head = new Uint8Array(0);
    if (length > MAX_PAYLOAD_BYTES) {
      this.#stop();
      return false;
    }
    if (!rpc || length === 0) this.#skip = length;
    else {
      this.#collecting = [];
      this.#need = length;
      this.#total = length;
    }
    return true;
  }

  #payload(out: Rpc[], wanted: () => boolean): void {
    const parts = this.#collecting ?? [];
    this.#collecting = undefined;
    if (!wanted()) return;
    let payload = parts[0] ?? new Uint8Array(0);
    if (parts.length > 1) {
      payload = new Uint8Array(this.#total);
      let at = 0;
      for (const part of parts) {
        payload.set(part, at);
        at += part.byteLength;
      }
    }
    const message = rpcOf(payload);
    if (message !== undefined) out.push(message);
  }

  #stop(): number {
    this.#mode = "off";
    this.#line = new Uint8Array(0);
    this.#collecting = undefined;
    return Number.MAX_SAFE_INTEGER;
  }
}
