import type { DataHandler, Link } from "../link.ts";
import { field, isFramedHello, isFramedReply, type Rpc } from "../rpc-lines.ts";
import { type AuditCall, auditCallOf } from "./audit-call.ts";
import { RpcReader } from "./rpc-reader.ts";

/** Who made a call, as this host authenticated the session: a member's name and hostId, or a device's key id. */
export interface AuditCaller {
  readonly kind: "member" | "client" | "device";
  readonly id: string;
  readonly name?: string;
}

/** How the call's answer ended; an exec's exit code, signal and timeout, or a JSON-RPC error's code. */
export interface AuditOutcome {
  readonly result: "ok" | "error" | "closed";
  readonly exit?: number | null;
  readonly signal?: number;
  readonly timedOut?: true;
  readonly error?: number;
}

export type AuditRecord = AuditCall &
  Partial<AuditOutcome> & {
    readonly at: string;
    readonly caller: AuditCaller;
    readonly via: string;
    readonly ms?: number;
  };

export interface AuditSink {
  append(record: AuditRecord): void;
}

export interface AuditContext {
  readonly caller: AuditCaller;
  /** The transport the session came over (`lan`, `relay`, `mcp`). */
  readonly via: string;
  readonly sink: AuditSink;
  readonly now?: () => number;
}

/** Calls awaiting an answer, past which a call is recorded at once, without its outcome. */
export const MAX_PENDING = 1024;

/** The outcome an answer carries, read by name: an exec's stdout and stderr and a read's text are never looked at. */
export function outcomeOf(answer: Rpc): AuditOutcome {
  if (answer.error !== undefined) {
    const code = field(answer.error, "code");
    return typeof code === "number" ? { result: "error", error: code } : { result: "error" };
  }
  const exit = field(answer.result, "code");
  const signal = field(answer.result, "signal");
  return {
    result: "ok",
    ...(typeof exit === "number" || exit === null ? { exit } : {}),
    ...(typeof signal === "number" ? { signal } : {}),
    ...(field(answer.result, "timed_out") === true ? { timedOut: true as const } : {}),
  };
}

/** The one line a call leaves: when it started, who made it and how, what it was, and how its answer ended. */
export function recordOf(
  context: Omit<AuditContext, "sink">,
  call: AuditCall,
  started: number,
  outcome: AuditOutcome | undefined,
): AuditRecord {
  const now = context.now ?? Date.now;
  return {
    at: new Date(started).toISOString(),
    caller: context.caller,
    via: context.via,
    ...call,
    ...outcome,
    ...(outcome === undefined ? {} : { ms: Math.max(0, now() - started) }),
  };
}

function quietly(read: () => void): void {
  try {
    read();
  } catch {
    // A reading that fails is the audit's loss alone: the session's bytes have already gone on unchanged.
  }
}

interface Pending {
  readonly call: AuditCall;
  readonly started: number;
}

/**
 * Wraps a session's link to its core so every call the audit log keeps ({@link auditCallOf}) is recorded once, when
 * its answer comes back or the session ends. Bytes pass both ways unchanged and in order; reading them never throws
 * into the session, and a record that cannot be written is the sink's to count.
 */
export function auditedLink(core: Link, context: AuditContext): Link {
  const now = context.now ?? Date.now;
  const requests = new RpcReader(isFramedHello);
  const answers = new RpcReader(isFramedReply);
  const pending = new Map<string, Pending>();
  const write = (call: AuditCall, started: number, outcome: AuditOutcome | undefined): void =>
    context.sink.append(recordOf(context, call, started, outcome));
  const sent = (bytes: Uint8Array): void => {
    for (const request of requests.read(bytes)) {
      const call = auditCallOf(request.method, request.params);
      if (call === undefined) continue;
      const started = now();
      const key = request.id === undefined || request.id === null ? undefined : JSON.stringify(request.id);
      if (key === undefined || pending.size >= MAX_PENDING) write(call, started, undefined);
      else pending.set(key, { call, started });
    }
  };
  const received = (bytes: Uint8Array): void => {
    for (const answer of answers.read(bytes, () => pending.size > 0)) {
      if (answer.method !== undefined || answer.id === undefined) continue;
      const key = JSON.stringify(answer.id);
      const call = pending.get(key);
      if (call === undefined) continue;
      pending.delete(key);
      write(call.call, call.started, outcomeOf(answer));
    }
  };
  const ended = (): void => {
    for (const { call, started } of pending.values()) write(call, started, { result: "closed" });
    pending.clear();
  };
  core.onClose(() => quietly(ended));
  return {
    send(bytes) {
      quietly(() => sent(bytes));
      return core.send(bytes);
    },
    onData(handler: DataHandler) {
      core.onData((bytes) => {
        quietly(() => received(bytes));
        return handler(bytes);
      });
    },
    onClose: (handler) => core.onClose(handler),
    close: () => core.close(),
  };
}
