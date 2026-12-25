import { encodeFrame, FrameDecoder, FrameKind, RPC_CHANNEL } from "@doriface/protocol";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuditLog, auditLogPath } from "../audit/audit-log.ts";
import type { AuditRecord, AuditSink } from "../audit/audit-tap.ts";
import type { ChildLink } from "../gateway.ts";
import type { DataHandler } from "../link.ts";
import { dial, gatewayOn, peerHello } from "./gateway-harness.ts";
import { machine } from "./mesh-history.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** One hc request as a framed channel-0 data frame. */
export const rpcFrame = (id: number, method: string, params: object): Uint8Array =>
  encodeFrame(RPC_CHANNEL, FrameKind.Data, encoder.encode(JSON.stringify({ jsonrpc: "2.0", id, method, params })));

/** What a fake core answers a method with: a result, or `{ error: message }` for a JSON-RPC error. */
export type CannedAnswer = (method: string) => object | { readonly error: string };

/** An hc core that answers the framed hello, then each request with `answer(method)`. */
export function fakeCore(answer: CannedAnswer = () => ({})): ChildLink {
  let handler: DataHandler | undefined;
  let hello = true;
  const frames = new FrameDecoder();
  const exited = Promise.withResolvers<void>();
  const reply = (bytes: Uint8Array): void => void handler?.(bytes);
  return {
    exited: exited.promise,
    async send(bytes) {
      let rest = bytes;
      if (hello) {
        hello = false;
        reply(encoder.encode('{"id":1,"jsonrpc":"2.0","result":{"framed":true,"generation":1}}\n'));
        rest = bytes.subarray(bytes.indexOf(0x0a) + 1);
      }
      for (const frame of frames.push(rest)) {
        const { id, method } = JSON.parse(decoder.decode(frame.payload));
        const result = answer(method);
        const body =
          "error" in result && typeof result.error === "string"
            ? { jsonrpc: "2.0", id, error: { code: -32001, message: result.error } }
            : { jsonrpc: "2.0", id, result };
        reply(encodeFrame(RPC_CHANNEL, FrameKind.Data, encoder.encode(JSON.stringify(body))));
      }
    },
    onData: (next) => void (handler = next),
    onClose: () => undefined,
    close: () => exited.resolve(),
  };
}

/** A real audit log in a fresh state dir, with a sink that resolves `written` once `count` records went through it. */
export function auditLogFor(count: number) {
  const dir = mkdtempSync(join(tmpdir(), "audit-"));
  const log = new AuditLog(dir, { log: () => undefined });
  const records: AuditRecord[] = [];
  const written = Promise.withResolvers<void>();
  const sink: AuditSink = {
    append(record) {
      log.append(record);
      records.push(record);
      if (records.length === count) written.resolve();
    },
  };
  return {
    dir,
    log,
    sink,
    records,
    written: written.promise,
    /** Everything the log file holds, as it is on disk. */
    text: () => readFileSync(auditLogPath(dir), "utf8"),
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/**
 * A member's framed hc session through a real gateway, with its calls recorded into `audit`'s log: `call` sends one
 * request, `close` ends the session.
 */
export async function memberSession(audit: ReturnType<typeof auditLogFor>, answer?: CannedAnswer) {
  const [founder, member] = [machine("founder"), machine("member")];
  const setup = gatewayOn(founder, member, { dir: audit.dir, openPipe: () => fakeCore(answer), audit: audit.sink });
  const run = await dial(setup, member.identity.noise, founder);
  run.send(peerHello(member.hcId));
  let id = 1;
  return {
    member,
    call: (method: string, params: object): void => run.client.send(rpcFrame(++id, method, params)),
    close: () => run.client.close(),
  };
}
