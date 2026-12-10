/**
 * Minimal Workers / Durable Objects runtime bindings declared locally rather than via @cloudflare/workers-types,
 * keeping `tsc -b` free of conflicts with `@types/bun`.
 */

export interface SqlCursor {
  toArray(): Record<string, unknown>[];
}

export interface SqlStorage {
  exec(query: string, ...bindings: unknown[]): SqlCursor;
}

export interface DurableObjectStorage {
  readonly sql: SqlStorage;
  get<T = unknown>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
  setAlarm(scheduledTime: number | Date): Promise<void>;
  deleteAlarm(): Promise<void>;
}

export interface WorkerWebSocket {
  accept(): void;
  send(message: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "message", listener: (event: { readonly data: string | ArrayBuffer }) => void): void;
  addEventListener(type: "close", listener: (event: { readonly code: number; readonly reason: string }) => void): void;
  addEventListener(type: "error", listener: () => void): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
  readonly readyState: number;
}

export interface DurableObjectState {
  readonly storage: DurableObjectStorage;
  acceptWebSocket(ws: WorkerWebSocket, tags?: readonly string[]): void;
  getWebSockets(tag?: string): WorkerWebSocket[];
  waitUntil(promise: Promise<unknown>): void;
  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
}

export interface DurableObjectStub {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStub;
}

export interface RateLimiter {
  limit(options: { readonly key: string }): Promise<{ readonly success: boolean }>;
}

export interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export interface WorkerEnv {
  readonly ROOM: DurableObjectNamespace;
  readonly PAIR_SLOT: DurableObjectNamespace;
  readonly COUNTS: DurableObjectNamespace;
  readonly PASS_AUTH: DurableObjectNamespace;
  readonly CONNECT_LIMIT: RateLimiter;
  readonly PAIR_LIMIT: RateLimiter;
  readonly VERSION?: string;
  readonly PASSES?: string;
  readonly PASS_KEYS?: string;
  readonly PASS_KID?: string;
  readonly PASS_TTL_S?: string;
  readonly PROOF_WINDOW_S?: string;
  readonly PASS_REQUEST_S?: string;
  readonly PASS_KEYS_UNAVAILABLE?: string;
  readonly PENDING_TIMEOUT_MS?: string;
  readonly IDLE_TIMEOUT_MS?: string;
  readonly AUTH_TIMEOUT_MS?: string;
  readonly HOLD_WINDOW_MS?: string;
  readonly COUNTS_SYNC?: string;
  readonly LOG_PROVEN?: string;
  readonly RELAY_STATS_TOKEN?: string;
}

export function createWebSocketPair(): readonly [WorkerWebSocket, WorkerWebSocket] {
  const Ctor: unknown = Reflect.get(globalThis, "WebSocketPair");
  if (typeof Ctor !== "function") throw new Error("WebSocketPair is not available in this runtime");
  const pair: unknown = Reflect.construct(Ctor, []);
  const client = Reflect.get(pair as object, 0) as WorkerWebSocket;
  const server = Reflect.get(pair as object, 1) as WorkerWebSocket;
  return [client, server];
}

export function upgradeResponse(webSocket: WorkerWebSocket): Response {
  const init: ResponseInit & { webSocket: WorkerWebSocket } = { status: 101, webSocket };
  return new Response(null, init);
}
