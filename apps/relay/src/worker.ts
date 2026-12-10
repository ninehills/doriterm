import {
  CloseCode,
  fromBase64Url,
  parseTrafficClass,
  type ProofRole,
  relayOriginOf,
  sendableCloseCode,
  toBase64Url,
  type TrafficClass,
} from "@doriface/relay-client/wire";
import {
  createWebSocketPair,
  type DurableObjectState,
  type SqlStorage,
  upgradeResponse,
  type WorkerEnv,
  type WorkerExecutionContext,
  type WorkerWebSocket,
} from "./bindings.ts";
import { parseRelayConfig, type RelayConfig } from "./config.ts";
import { CountsEngine, type CountMetric } from "./core/counts.ts";
import {
  PairSlotEngine,
  type PairSlotAdmitOutcome,
  type PairSlotLookupOutcome,
  type PairSlotRegistration,
  type PairSlotSnapshot,
} from "./core/pair-slot.ts";
import { PassAuthorityEngine, type PassHealthFields } from "./core/pass-authority.ts";
import {
  authorizeStatsRequest,
  buildHealthPayload,
  isWebSocketUpgrade,
  jsonResponse,
  matchRelayRoute,
  PAIR_CORS_HEADERS,
} from "./core/routes.ts";
import {
  type ClientConnectMeta,
  type CountsPort,
  type HostConnectMeta,
  type PassIssuerPort,
  RoomEngine,
  type RoomStateStore,
  type SlotRegistryPort,
  type SocketPort,
} from "./core/room.ts";
import { DualWindowLimiter, FixedWindowLimiter } from "./core/sliding-limit.ts";
import { sourceKeyOf } from "./core/source-key.ts";
import type { SqlPort } from "./core/sql.ts";

const INTERNAL_ORIGIN = "https://relay.internal";

function envToRecord(env: WorkerEnv): Record<string, string | undefined> {
  return {
    VERSION: env.VERSION,
    PASSES: env.PASSES,
    PASS_KEYS: env.PASS_KEYS,
    PASS_KID: env.PASS_KID,
    PASS_TTL_S: env.PASS_TTL_S,
    PROOF_WINDOW_S: env.PROOF_WINDOW_S,
    PASS_REQUEST_S: env.PASS_REQUEST_S,
    PASS_KEYS_UNAVAILABLE: env.PASS_KEYS_UNAVAILABLE,
    PENDING_TIMEOUT_MS: env.PENDING_TIMEOUT_MS,
    IDLE_TIMEOUT_MS: env.IDLE_TIMEOUT_MS,
    AUTH_TIMEOUT_MS: env.AUTH_TIMEOUT_MS,
    HOLD_WINDOW_MS: env.HOLD_WINDOW_MS,
    COUNTS_SYNC: env.COUNTS_SYNC,
    LOG_PROVEN: env.LOG_PROVEN,
    RELAY_STATS_TOKEN: env.RELAY_STATS_TOKEN,
  };
}

function sqlPortOf(sql: SqlStorage): SqlPort {
  return {
    exec: (query, ...params) => sql.exec(query, ...params).toArray(),
  };
}

function rejectUpgrade(code: number, reason: string): Response {
  const [client, server] = createWebSocketPair();
  server.accept();
  server.close(code, reason);
  return upgradeResponse(client);
}

async function postJson<T>(
  stub: { fetch(input: Request | string, init?: RequestInit): Promise<Response> },
  path: string,
  body: unknown,
): Promise<T> {
  const response = await stub.fetch(`${INTERNAL_ORIGIN}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return (await response.json()) as T;
}

async function getJson<T>(
  stub: { fetch(input: Request | string, init?: RequestInit): Promise<Response> },
  path: string,
): Promise<T> {
  const response = await stub.fetch(`${INTERNAL_ORIGIN}${path}`);
  return (await response.json()) as T;
}

interface VerifyResponse {
  readonly kind: "absent" | "valid" | "invalid";
  readonly proverHostId?: string;
  readonly rateLimited?: boolean;
  readonly reason?: string;
}

export class PassAuthority {
  readonly #engine: PassAuthorityEngine;
  readonly #perKeyLimiter: FixedWindowLimiter;
  readonly #restoreLimiter: DualWindowLimiter;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    const config = parseRelayConfig(envToRecord(env));
    this.#engine = new PassAuthorityEngine(config.pass, sqlPortOf(ctx.storage.sql));
    this.#perKeyLimiter = new FixedWindowLimiter(config.rates.connectLimit, config.rates.connectPeriodMs);
    this.#restoreLimiter = new DualWindowLimiter(
      config.rates.restorePerMinute,
      config.rates.restoreMinuteMs,
      config.rates.restorePerDay,
      config.rates.restoreDayMs,
    );
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return jsonResponse(this.#engine.healthFields());
    }
    if (url.pathname === "/issue") {
      const body = (await request.json()) as {
        readonly signPubB64u: string;
        readonly relayOrigin: string;
        readonly nowMs: number;
      };
      const signPub = fromBase64Url(body.signPubB64u);
      const pass = signPub === undefined ? undefined : this.#engine.issuePass(signPub, body.relayOrigin, body.nowMs);
      return jsonResponse({ passB64u: pass === undefined ? null : toBase64Url(pass) });
    }
    if (url.pathname === "/verify") {
      const body = (await request.json()) as {
        readonly proof: string;
        readonly relayOrigin: string;
        readonly role: ProofRole;
        readonly target: string;
        readonly nowMs: number;
      };
      const result = this.#engine.verifyProof(body.proof, body.relayOrigin, body.role, body.target, body.nowMs);
      if (result.kind !== "valid") return jsonResponse(result);
      const allowed = this.#perKeyLimiter.consume(result.proverHostId, body.nowMs);
      return jsonResponse({ kind: "valid", proverHostId: result.proverHostId, rateLimited: !allowed });
    }
    if (url.pathname === "/restore-limit") {
      const body = (await request.json()) as { readonly sourceKey: string; readonly nowMs: number };
      return jsonResponse({ allowed: this.#restoreLimiter.consume(body.sourceKey, body.nowMs) });
    }
    return new Response("not found", { status: 404 });
  }
}

export class RelayCounts {
  readonly #engine: CountsEngine;

  constructor(ctx: DurableObjectState) {
    this.#engine = new CountsEngine(sqlPortOf(ctx.storage.sql));
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/sketch") {
      const body = (await request.json()) as {
        readonly metric: CountMetric;
        readonly subject: string;
        readonly traffic: TrafficClass | undefined;
        readonly nowMs: number;
      };
      this.#engine.recordSketch(body.metric, body.subject, body.traffic, body.nowMs);
      return jsonResponse({ ok: true });
    }
    if (url.pathname === "/bytes") {
      const body = (await request.json()) as {
        readonly traffic: TrafficClass | undefined;
        readonly toHost: number;
        readonly toClient: number;
        readonly nowMs: number;
      };
      this.#engine.recordBytes(body.traffic, body.toHost, body.toClient, body.nowMs);
      return jsonResponse({ ok: true });
    }
    if (url.pathname === "/mesh-pair") {
      const body = (await request.json()) as {
        readonly proverHostId: string;
        readonly targetHostId: string;
        readonly traffic: TrafficClass | undefined;
        readonly nowMs: number;
      };
      this.#engine.recordMeshPair(body.proverHostId, body.targetHostId, body.traffic, body.nowMs);
      return jsonResponse({ ok: true });
    }
    if (url.pathname === "/summary") {
      const nowParam = Number(url.searchParams.get("nowMs") ?? Date.now());
      return jsonResponse(this.#engine.summary(Number.isFinite(nowParam) ? nowParam : Date.now()));
    }
    return new Response("not found", { status: 404 });
  }
}

export class PairSlot {
  readonly #ctx: DurableObjectState;
  readonly #config: RelayConfig;
  #engine: PairSlotEngine | undefined;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    this.#ctx = ctx;
    this.#config = parseRelayConfig(envToRecord(env));
  }

  async #getEngine(): Promise<PairSlotEngine> {
    if (this.#engine !== undefined) return this.#engine;
    const saved = await this.#ctx.storage.get<PairSlotSnapshot>("state");
    this.#engine = new PairSlotEngine(this.#config.pairSlot, saved);
    return this.#engine;
  }

  async #persist(engine: PairSlotEngine): Promise<void> {
    await this.#ctx.storage.put("state", engine.snapshot());
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const engine = await this.#getEngine();

    if (url.pathname === "/register") {
      const body = (await request.json()) as {
        readonly record: Omit<PairSlotRegistration, "registeredAt">;
        readonly nowMs: number;
      };
      const result = engine.register(body.record, body.nowMs);
      await this.#persist(engine);
      return jsonResponse({ result });
    }
    if (url.pathname === "/release") {
      const body = (await request.json()) as { readonly hostId: string };
      const released = engine.release(body.hostId);
      if (released) await this.#persist(engine);
      return jsonResponse({ released });
    }
    if (url.pathname === "/lookup") {
      const body = (await request.json()) as { readonly sourceKey: string; readonly nowMs: number };
      const outcome = engine.lookup(body.sourceKey, body.nowMs);
      await this.#persist(engine);
      return jsonResponse(outcome);
    }
    if (url.pathname === "/admit") {
      const body = (await request.json()) as {
        readonly hostId: string;
        readonly sourceKey: string;
        readonly nowMs: number;
      };
      const result = engine.admitSession(body.hostId, body.sourceKey, body.nowMs);
      await this.#persist(engine);
      return jsonResponse({ result });
    }
    if (url.pathname === "/answered") {
      const body = (await request.json()) as { readonly nowMs: number };
      engine.recordAnswered(body.nowMs);
      await this.#persist(engine);
      return jsonResponse({ ok: true });
    }
    return new Response("not found", { status: 404 });
  }
}

function serverCloseCode(code: number): number {
  if (code === 1000 || code === 1001 || code === 1002 || code === 1003 || (code >= 1007 && code <= 1011)) return code;
  return sendableCloseCode(code);
}

function wrapWorkerSocket(id: string, ws: WorkerWebSocket): SocketPort {
  return {
    id,
    sendBinary(data) {
      try {
        ws.send(data);
      } catch {
        // Peer socket already closed.
      }
    },
    sendText(text) {
      try {
        ws.send(text);
      } catch {
        // Peer socket already closed.
      }
    },
    close(code, reason) {
      try {
        ws.close(serverCloseCode(code), reason);
      } catch {
        // Already closed.
      }
    },
  };
}

export class Room {
  readonly #ctx: DurableObjectState;
  readonly #env: WorkerEnv;
  readonly #config: RelayConfig;
  #engine: RoomEngine | undefined;
  #nextSocketSeq = 1;
  #scheduledAlarm: number | undefined;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    this.#ctx = ctx;
    this.#env = env;
    this.#config = parseRelayConfig(envToRecord(env));
  }

  #ensureEngine(hostId: string): RoomEngine {
    if (this.#engine !== undefined) return this.#engine;

    const slots: SlotRegistryPort = {
      registerSlot: async (slot, record, nowMs) => {
        const stub = this.#env.PAIR_SLOT.get(this.#env.PAIR_SLOT.idFromName(slot));
        const res = await postJson<{ readonly result: "registered" | "taken" }>(stub, "/register", { record, nowMs });
        return res.result;
      },
      releaseSlot: async (slot, ownerHostId) => {
        const stub = this.#env.PAIR_SLOT.get(this.#env.PAIR_SLOT.idFromName(slot));
        await postJson(stub, "/release", { hostId: ownerHostId });
      },
      admitPairSession: async (slot, targetHostId, sourceKey, nowMs) => {
        const stub = this.#env.PAIR_SLOT.get(this.#env.PAIR_SLOT.idFromName(slot));
        const res = await postJson<{ readonly result: PairSlotAdmitOutcome }>(stub, "/admit", {
          hostId: targetHostId,
          sourceKey,
          nowMs,
        });
        return res.result;
      },
      recordPairAnswered: async (slot, nowMs) => {
        const stub = this.#env.PAIR_SLOT.get(this.#env.PAIR_SLOT.idFromName(slot));
        await postJson(stub, "/answered", { nowMs });
      },
    };

    const passes: PassIssuerPort = {
      enabled: this.#config.pass.mode === "on",
      keysUnavailable: this.#config.pass.keysUnavailable,
      issuePass: async (signPub, relayOrigin, nowMs) => {
        if (this.#config.pass.mode !== "on" || this.#config.pass.keysUnavailable) return undefined;
        const stub = this.#env.PASS_AUTH.get(this.#env.PASS_AUTH.idFromName("global"));
        const res = await postJson<{ readonly passB64u: string | null }>(stub, "/issue", {
          signPubB64u: toBase64Url(signPub),
          relayOrigin,
          nowMs,
        });
        return res.passB64u === null ? undefined : fromBase64Url(res.passB64u);
      },
    };

    const countsStub = () => this.#env.COUNTS.get(this.#env.COUNTS.idFromName("global"));
    const counts: CountsPort = {
      recordHost: async (id, traffic, nowMs) => {
        await postJson(countsStub(), "/sketch", { metric: "host", subject: id, traffic, nowMs });
      },
      recordReached: async (id, traffic, nowMs) => {
        await postJson(countsStub(), "/sketch", { metric: "reached", subject: id, traffic, nowMs });
      },
      recordDevice: async (sourceKey, traffic, nowMs) => {
        await postJson(countsStub(), "/sketch", { metric: "device", subject: sourceKey, traffic, nowMs });
      },
      recordMeshPair: async (proverHostId, targetHostId, traffic, nowMs) => {
        await postJson(countsStub(), "/mesh-pair", { proverHostId, targetHostId, traffic, nowMs });
      },
      recordBytes: async (traffic, toHost, toClient, nowMs) => {
        await postJson(countsStub(), "/bytes", { traffic, toHost, toClient, nowMs });
      },
    };

    const stateStore: RoomStateStore = {
      getRegisteredSlot: async () => this.#ctx.storage.get<string>("registeredSlot"),
      setRegisteredSlot: async (slot) => {
        if (slot === undefined) await this.#ctx.storage.delete("registeredSlot");
        else await this.#ctx.storage.put("registeredSlot", slot);
      },
    };

    this.#engine = new RoomEngine({
      hostId,
      limits: this.#config.room,
      countsSync: this.#config.countsSync,
      slots,
      passes,
      counts,
      stateStore,
      onSchedule: (deadlineMs) => {
        this.#scheduleAlarm(deadlineMs);
      },
      now: () => Date.now(),
    });
    return this.#engine;
  }

  #scheduleAlarm(deadlineMs: number | undefined): void {
    if (deadlineMs === undefined) {
      if (this.#scheduledAlarm !== undefined) {
        this.#scheduledAlarm = undefined;
        this.#ctx.waitUntil(this.#ctx.storage.deleteAlarm());
      }
      return;
    }
    const target = Math.max(Date.now() + 1, deadlineMs);
    if (this.#scheduledAlarm !== undefined && Math.abs(this.#scheduledAlarm - target) < 25) return;
    this.#scheduledAlarm = target;
    this.#ctx.waitUntil(this.#ctx.storage.setAlarm(target));
  }

  async fetch(request: Request): Promise<Response> {
    const roleHeader = request.headers.get("x-relay-role");
    const hostId = request.headers.get("x-relay-host-id");
    if (hostId === null || (roleHeader !== "host" && roleHeader !== "client" && roleHeader !== "restore")) {
      return new Response("bad internal request", { status: 400 });
    }

    const engine = this.#ensureEngine(hostId);
    if (roleHeader !== "host" && !engine.canAcceptOrHoldClient(Date.now())) {
      return rejectUpgrade(CloseCode.HostOffline, "host offline");
    }

    const [client, server] = createWebSocketPair();
    const socketId = `s${this.#nextSocketSeq++}`;
    const isHost = roleHeader === "host";
    // Standard server.accept() avoids workerd#7566's 10 s close delay on silent hibernatable sockets.
    server.accept();
    const port = wrapWorkerSocket(socketId, server);

    let closed = false;
    const handleClose = (code: number): void => {
      if (closed) return;
      closed = true;
      try {
        server.close(serverCloseCode(code), "");
      } catch {
        // Already closed.
      }
      if (isHost) engine.handleHostClose(socketId);
      else engine.handleClientClose(socketId, code);
    };

    server.addEventListener("message", (event) => {
      const payload = typeof event.data === "string" ? event.data : new Uint8Array(event.data);
      if (isHost) {
        this.#ctx.waitUntil(engine.handleHostMessage(socketId, payload));
      } else {
        this.#ctx.waitUntil(engine.handleClientMessage(socketId, payload));
      }
    });
    server.addEventListener("close", (event) => handleClose(event.code));
    server.addEventListener("error", () => handleClose(CloseCode.GoingAway));

    if (isHost) {
      const meta: HostConnectMeta = {
        relayOrigin: request.headers.get("x-relay-origin") ?? relayOriginOf(request.url),
        credit: request.headers.get("x-relay-credit") === "1",
        passOptIn: request.headers.get("x-relay-pass") === "1",
        batch: request.headers.get("x-relay-batch") === "1",
        traffic: parseTrafficClass(request.headers.get("x-relay-traffic")),
      };
      engine.acceptHost(port, meta);
      return upgradeResponse(client);
    }

    const prover = request.headers.get("x-relay-prover") ?? undefined;
    const pairSlot = request.headers.get("x-relay-pair-slot") ?? undefined;
    const meta: ClientConnectMeta = {
      sourceKey: request.headers.get("x-relay-source") ?? "unknown",
      pairSlot: pairSlot !== undefined && pairSlot.length > 0 ? pairSlot : undefined,
      restore: roleHeader === "restore",
      credit: request.headers.get("x-relay-credit") === "1",
      proverHostId: prover !== undefined && prover.length > 0 ? prover : undefined,
      traffic: parseTrafficClass(request.headers.get("x-relay-traffic")),
    };
    this.#ctx.waitUntil(engine.acceptClient(port, meta));
    return upgradeResponse(client);
  }

  alarm(): void {
    this.#scheduledAlarm = undefined;
    this.#engine?.tick(Date.now());
  }
}

function cleanForwardHeaders(request: Request, entries: Readonly<Record<string, string | undefined>>): Headers {
  const headers = new Headers(request.headers);
  for (const key of Array.from(headers.keys())) {
    if (key.toLowerCase().startsWith("x-relay-")) headers.delete(key);
  }
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined) headers.set(key, value);
  }
  return headers;
}

export default {
  async fetch(request: Request, env: WorkerEnv, _ctx: WorkerExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const route = matchRelayRoute(request, url);
    if (route === undefined) return new Response("not found", { status: 404 });
    if (route.kind === "error") return jsonResponse({ error: route.message }, route.status);

    const config = parseRelayConfig(envToRecord(env));
    const nowMs = Date.now();

    if (route.kind === "healthz") {
      const passStub = env.PASS_AUTH.get(env.PASS_AUTH.idFromName("global"));
      const passHealth = await getJson<PassHealthFields>(passStub, "/health");
      const payload = buildHealthPayload(config.version, passHealth);
      if (route.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
        });
      }
      return jsonResponse(payload);
    }

    if (route.kind === "stats") {
      const auth = authorizeStatsRequest(request, config.statsToken);
      if (auth === "not_configured") return new Response("not found", { status: 404 });
      if (auth === "unauthorized") {
        return new Response("unauthorized", { status: 401, headers: { "www-authenticate": "Bearer" } });
      }
      const countsStub = env.COUNTS.get(env.COUNTS.idFromName("global"));
      const summary = await getJson<unknown>(countsStub, `/summary?nowMs=${nowMs}`);
      return jsonResponse(summary);
    }

    if (route.kind === "pair_options") {
      return new Response(null, { status: 204, headers: PAIR_CORS_HEADERS });
    }

    const sourceKey = sourceKeyOf(request.headers.get("cf-connecting-ip"));

    if (route.kind === "pair_lookup") {
      const limit = await env.PAIR_LIMIT.limit({ key: sourceKey });
      if (!limit.success) return jsonResponse({ error: "rate limited" }, 429, PAIR_CORS_HEADERS);
      if (route.slot === undefined) return jsonResponse({ error: "not found" }, 404, PAIR_CORS_HEADERS);
      const slotStub = env.PAIR_SLOT.get(env.PAIR_SLOT.idFromName(route.slot));
      const outcome = await postJson<PairSlotLookupOutcome>(slotStub, "/lookup", { sourceKey, nowMs });
      if (outcome.status === 200) return jsonResponse(outcome.body, 200, PAIR_CORS_HEADERS);
      return jsonResponse(
        { error: outcome.status === 429 ? "rate limited" : "not found" },
        outcome.status,
        PAIR_CORS_HEADERS,
      );
    }

    if (!isWebSocketUpgrade(request)) {
      return new Response("Upgrade Required", { status: 426 });
    }

    if (route.kind === "restore") {
      const passStub = env.PASS_AUTH.get(env.PASS_AUTH.idFromName("global"));
      const check = await postJson<{ readonly allowed: boolean }>(passStub, "/restore-limit", { sourceKey, nowMs });
      if (!check.allowed) return rejectUpgrade(CloseCode.RateLimited, "rate limited");
      const roomStub = env.ROOM.get(env.ROOM.idFromName(route.hostId));
      const headers = cleanForwardHeaders(request, {
        "x-relay-role": "restore",
        "x-relay-host-id": route.hostId,
        "x-relay-source": sourceKey,
      });
      return roomStub.fetch(new Request(request.url, { headers }));
    }

    const relayOrigin = relayOriginOf(request.url);
    let proverHostId: string | undefined;

    if (route.proof !== undefined) {
      const passStub = env.PASS_AUTH.get(env.PASS_AUTH.idFromName("global"));
      const verification = await postJson<VerifyResponse>(passStub, "/verify", {
        proof: route.proof,
        relayOrigin,
        role: route.kind,
        target: route.hostId,
        nowMs,
      });
      if (verification.kind === "invalid") {
        await env.CONNECT_LIMIT.limit({ key: sourceKey });
        return rejectUpgrade(CloseCode.PassRefused, "invalid proof");
      }
      if (verification.kind === "valid") {
        if (verification.rateLimited === true) {
          return rejectUpgrade(CloseCode.RateLimited, "rate limited");
        }
        proverHostId = verification.proverHostId;
        if (config.logProven) console.log(JSON.stringify({ ev: "proven", role: route.kind }));
      }
    }

    if (proverHostId === undefined) {
      const limit = await env.CONNECT_LIMIT.limit({ key: sourceKey });
      if (!limit.success) return rejectUpgrade(CloseCode.RateLimited, "rate limited");
    }

    if (route.kind === "client" && route.pairSlotRaw !== undefined && route.pairSlot === undefined) {
      return rejectUpgrade(CloseCode.PairSlotUnknown, "pair slot unknown");
    }

    const roomStub = env.ROOM.get(env.ROOM.idFromName(route.hostId));
    const headers = cleanForwardHeaders(request, {
      "x-relay-role": route.kind,
      "x-relay-host-id": route.hostId,
      "x-relay-origin": relayOrigin,
      "x-relay-source": sourceKey,
      "x-relay-prover": proverHostId,
      "x-relay-pair-slot": route.kind === "client" ? route.pairSlot : undefined,
      "x-relay-credit": route.credit ? "1" : "0",
      "x-relay-pass": route.kind === "host" && route.passOptIn ? "1" : "0",
      "x-relay-batch": route.kind === "host" && route.batch ? "1" : "0",
      "x-relay-traffic": route.traffic,
    });
    return roomStub.fetch(new Request(request.url, { headers }));
  },
};
