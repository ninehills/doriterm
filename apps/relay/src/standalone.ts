import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { CloseCode, relayOriginOf, sendableCloseCode } from "@doriface/relay-client/wire";
import { parseRelayConfig, type RelayConfig } from "./config.ts";
import { CountsEngine } from "./core/counts.ts";
import { PairSlotEngine } from "./core/pair-slot.ts";
import { PassAuthorityEngine } from "./core/pass-authority.ts";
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
  type SlotRegistryPort,
  type SocketPort,
} from "./core/room.ts";
import { DualWindowLimiter, FixedWindowLimiter } from "./core/sliding-limit.ts";
import { sourceKeyOf } from "./core/source-key.ts";
import type { SqlPort } from "./core/sql.ts";

export interface StandaloneRelayOptions {
  readonly relayOrigin: string;
  readonly dbPath: string;
  readonly config: RelayConfig;
  readonly now?: () => number;
}

export type RelaySocketData =
  | { readonly kind: "reject"; readonly code: number; readonly reason: string }
  | { readonly kind: "host"; readonly id: string; readonly hostId: string; readonly meta: HostConnectMeta }
  | { readonly kind: "client"; readonly id: string; readonly hostId: string; readonly meta: ClientConnectMeta };

export interface StandaloneRelay {
  readonly websocket: Bun.WebSocketHandler<RelaySocketData>;
  handleFetch(req: Request, server: Bun.Server<RelaySocketData>): Response | undefined | Promise<Response | undefined>;
  healthPayload(): Record<string, unknown>;
  close(): void;
}

function bunSqlPort(db: Database): SqlPort {
  return {
    exec: (sql, ...params) =>
      db.query(sql).all(...(params as Parameters<ReturnType<Database["query"]>["all"]>)) as Record<string, unknown>[],
  };
}

function serverCloseCode(code: number): number {
  if (code === 1000 || code === 1001 || code === 1002 || code === 1003 || (code >= 1007 && code <= 1011)) return code;
  return sendableCloseCode(code);
}

function wrapBunSocket(id: string, ws: Bun.ServerWebSocket<RelaySocketData>): SocketPort {
  return {
    id,
    sendBinary(data) {
      if (ws.readyState === 1) ws.sendBinary(data);
    },
    sendText(text) {
      if (ws.readyState === 1) ws.sendText(text);
    },
    close(code, reason) {
      if (ws.readyState === 0 || ws.readyState === 1) ws.close(serverCloseCode(code), reason);
    },
  };
}

export function createStandaloneRelay(options: StandaloneRelayOptions): StandaloneRelay {
  const { config } = options;
  const now = options.now ?? (() => Date.now());
  const configuredOrigin = options.relayOrigin.trim().length > 0 ? relayOriginOf(options.relayOrigin) : undefined;

  if (options.dbPath !== ":memory:") {
    mkdirSync(dirname(options.dbPath), { recursive: true });
  }
  const db = new Database(options.dbPath);
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA busy_timeout = 5000");

  const sql = bunSqlPort(db);
  const countsEngine = new CountsEngine(sql);
  const passEngine = new PassAuthorityEngine(config.pass, sql);

  const connectLimiter = new FixedWindowLimiter(config.rates.connectLimit, config.rates.connectPeriodMs);
  const perKeyLimiter = new FixedWindowLimiter(config.rates.connectLimit, config.rates.connectPeriodMs);
  const pairLimiter = new FixedWindowLimiter(config.rates.pairLimit, config.rates.pairPeriodMs);
  const restoreLimiter = new DualWindowLimiter(
    config.rates.restorePerMinute,
    config.rates.restoreMinuteMs,
    config.rates.restorePerDay,
    config.rates.restoreDayMs,
  );

  const slotEngines = new Map<string, PairSlotEngine>();
  const getSlotEngine = (slot: string): PairSlotEngine => {
    let engine = slotEngines.get(slot);
    if (engine === undefined) {
      engine = new PairSlotEngine(config.pairSlot);
      slotEngines.set(slot, engine);
    }
    return engine;
  };

  const slotsPort: SlotRegistryPort = {
    registerSlot: async (slot, record, nowMs) => getSlotEngine(slot).register(record, nowMs),
    releaseSlot: async (slot, hostId) => {
      getSlotEngine(slot).release(hostId);
    },
    admitPairSession: async (slot, hostId, sourceKey, nowMs) =>
      getSlotEngine(slot).admitSession(hostId, sourceKey, nowMs),
    recordPairAnswered: async (slot, nowMs) => {
      getSlotEngine(slot).recordAnswered(nowMs);
    },
  };

  const passesPort: PassIssuerPort = {
    enabled: passEngine.enabled,
    keysUnavailable: passEngine.keysUnavailable,
    issuePass: async (signPub, relayOrigin, nowMs) => passEngine.issuePass(signPub, relayOrigin, nowMs),
  };

  const countsPort: CountsPort = {
    recordHost: async (hostId, traffic, nowMs) => countsEngine.recordSketch("host", hostId, traffic, nowMs),
    recordReached: async (hostId, traffic, nowMs) => countsEngine.recordSketch("reached", hostId, traffic, nowMs),
    recordDevice: async (sourceKey, traffic, nowMs) => countsEngine.recordSketch("device", sourceKey, traffic, nowMs),
    recordMeshPair: async (proverHostId, targetHostId, traffic, nowMs) =>
      countsEngine.recordMeshPair(proverHostId, targetHostId, traffic, nowMs),
    recordBytes: async (traffic, toHost, toClient, nowMs) => countsEngine.recordBytes(traffic, toHost, toClient, nowMs),
  };

  const rooms = new Map<string, RoomEngine>();
  const roomTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let nextSocketSeq = 1;
  let closed = false;

  const scheduleRoom = (hostId: string, deadlineMs: number | undefined): void => {
    const existing = roomTimers.get(hostId);
    if (existing !== undefined) {
      clearTimeout(existing);
      roomTimers.delete(hostId);
    }
    if (closed || deadlineMs === undefined) return;
    const delayMs = Math.max(1, deadlineMs - now());
    const timer = setTimeout(() => {
      roomTimers.delete(hostId);
      const room = rooms.get(hostId);
      if (room === undefined) return;
      room.tick(now());
      if (!room.hasActivity && room.nextDeadline() === undefined) {
        rooms.delete(hostId);
      }
    }, delayMs);
    roomTimers.set(hostId, timer);
  };

  const getRoom = (hostId: string): RoomEngine => {
    let room = rooms.get(hostId);
    if (room === undefined) {
      room = new RoomEngine({
        hostId,
        limits: config.room,
        countsSync: config.countsSync,
        slots: slotsPort,
        passes: passesPort,
        counts: countsPort,
        onSchedule: (deadlineMs) => scheduleRoom(hostId, deadlineMs),
        now,
      });
      rooms.set(hostId, room);
    }
    return room;
  };

  const upgradeOrReject = (req: Request, server: Bun.Server<RelaySocketData>, data: RelaySocketData): Response => {
    const upgraded = server.upgrade(req, { data });
    if (!upgraded) return new Response("Upgrade Required", { status: 426 });
    return new Response(null, { status: 101 });
  };

  const healthPayload = (): Record<string, unknown> => buildHealthPayload(config.version, passEngine.healthFields());

  const handleFetch = (req: Request, server: Bun.Server<RelaySocketData>): Response | undefined => {
    const url = new URL(req.url);
    const route = matchRelayRoute(req, url);
    if (route === undefined) return undefined;
    if (route.kind === "error") return jsonResponse({ error: route.message }, route.status);

    const nowMs = now();

    if (route.kind === "healthz") {
      if (route.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
        });
      }
      return jsonResponse(healthPayload());
    }

    if (route.kind === "stats") {
      const auth = authorizeStatsRequest(req, config.statsToken);
      if (auth === "not_configured") return new Response("not found", { status: 404 });
      if (auth === "unauthorized") {
        return new Response("unauthorized", { status: 401, headers: { "www-authenticate": "Bearer" } });
      }
      return jsonResponse(countsEngine.summary(nowMs));
    }

    if (route.kind === "pair_options") {
      return new Response(null, { status: 204, headers: PAIR_CORS_HEADERS });
    }

    const sourceKey = sourceKeyOf(req.headers.get("cf-connecting-ip"));

    if (route.kind === "pair_lookup") {
      if (!pairLimiter.consume(sourceKey, nowMs)) {
        return jsonResponse({ error: "rate limited" }, 429, PAIR_CORS_HEADERS);
      }
      if (route.slot === undefined) return jsonResponse({ error: "not found" }, 404, PAIR_CORS_HEADERS);
      const outcome = getSlotEngine(route.slot).lookup(sourceKey, nowMs);
      if (outcome.status === 200) return jsonResponse(outcome.body, 200, PAIR_CORS_HEADERS);
      return jsonResponse(
        { error: outcome.status === 429 ? "rate limited" : "not found" },
        outcome.status,
        PAIR_CORS_HEADERS,
      );
    }

    if (!isWebSocketUpgrade(req)) {
      return new Response("Upgrade Required", { status: 426 });
    }

    if (route.kind === "restore") {
      if (!restoreLimiter.consume(sourceKey, nowMs)) {
        return upgradeOrReject(req, server, { kind: "reject", code: CloseCode.RateLimited, reason: "rate limited" });
      }
      return upgradeOrReject(req, server, {
        kind: "client",
        id: `s${nextSocketSeq++}`,
        hostId: route.hostId,
        meta: {
          sourceKey,
          pairSlot: undefined,
          restore: true,
          credit: false,
          proverHostId: undefined,
          traffic: undefined,
        },
      });
    }

    const relayOrigin = configuredOrigin ?? relayOriginOf(req.url);
    let proverHostId: string | undefined;

    if (route.proof !== undefined) {
      const verification = passEngine.verifyProof(route.proof, relayOrigin, route.kind, route.hostId, nowMs);
      if (verification.kind === "invalid") {
        connectLimiter.consume(sourceKey, nowMs);
        return upgradeOrReject(req, server, {
          kind: "reject",
          code: CloseCode.PassRefused,
          reason: "invalid proof",
        });
      }
      if (verification.kind === "valid") {
        if (!perKeyLimiter.consume(verification.proverHostId, nowMs)) {
          return upgradeOrReject(req, server, {
            kind: "reject",
            code: CloseCode.RateLimited,
            reason: "rate limited",
          });
        }
        proverHostId = verification.proverHostId;
        if (config.logProven) console.log(JSON.stringify({ ev: "proven", role: route.kind }));
      }
    }

    if (proverHostId === undefined && !connectLimiter.consume(sourceKey, nowMs)) {
      return upgradeOrReject(req, server, { kind: "reject", code: CloseCode.RateLimited, reason: "rate limited" });
    }

    if (route.kind === "client" && route.pairSlotRaw !== undefined && route.pairSlot === undefined) {
      return upgradeOrReject(req, server, {
        kind: "reject",
        code: CloseCode.PairSlotUnknown,
        reason: "pair slot unknown",
      });
    }

    if (route.kind === "host") {
      return upgradeOrReject(req, server, {
        kind: "host",
        id: `s${nextSocketSeq++}`,
        hostId: route.hostId,
        meta: {
          relayOrigin,
          credit: route.credit,
          passOptIn: route.passOptIn,
          batch: route.batch,
          traffic: route.traffic,
        },
      });
    }

    return upgradeOrReject(req, server, {
      kind: "client",
      id: `s${nextSocketSeq++}`,
      hostId: route.hostId,
      meta: {
        sourceKey,
        pairSlot: route.pairSlot,
        restore: false,
        credit: route.credit,
        proverHostId,
        traffic: route.traffic,
      },
    });
  };

  const websocket: Bun.WebSocketHandler<RelaySocketData> = {
    perMessageDeflate: false,
    maxPayloadLength: config.room.maxMessageBytes * 2,
    idleTimeout: 0,
    open(ws) {
      const data = ws.data;
      if (data.kind === "reject") {
        ws.close(sendableCloseCode(data.code), data.reason);
        return;
      }
      const room = getRoom(data.hostId);
      const port = wrapBunSocket(data.id, ws);
      if (data.kind === "host") {
        room.acceptHost(port, data.meta);
      } else {
        void room.acceptClient(port, data.meta);
      }
    },
    message(ws, raw) {
      const data = ws.data;
      if (data.kind === "reject") return;
      const room = rooms.get(data.hostId);
      if (room === undefined) return;
      const payload = typeof raw === "string" ? raw : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      if (data.kind === "host") {
        void room.handleHostMessage(data.id, payload);
      } else {
        void room.handleClientMessage(data.id, payload);
      }
    },
    close(ws, code) {
      const data = ws.data;
      if (data.kind === "reject") return;
      const room = rooms.get(data.hostId);
      if (room === undefined) return;
      if (data.kind === "host") {
        room.handleHostClose(data.id);
      } else {
        room.handleClientClose(data.id, code);
      }
    },
  };

  const close = (): void => {
    closed = true;
    for (const timer of roomTimers.values()) clearTimeout(timer);
    roomTimers.clear();
    rooms.clear();
    db.close();
  };

  return { websocket, handleFetch, healthPayload, close };
}

if (import.meta.main) {
  const port = Number(process.env["PORT"] ?? "8787");
  const hostname = process.env["HOST"] ?? "127.0.0.1";
  const dbPath = process.env["RELAY_DB_PATH"] ?? "./relay.sqlite";
  const relayOrigin = process.env["RELAY_ORIGIN"] ?? "";
  const config = parseRelayConfig(process.env);
  const relay = createStandaloneRelay({ relayOrigin, dbPath, config });

  const server = Bun.serve<RelaySocketData>({
    hostname,
    port,
    fetch(req, srv) {
      return relay.handleFetch(req, srv) ?? new Response("not found", { status: 404 });
    },
    websocket: relay.websocket,
  });

  console.log(`doriface-relay listening on http://${server.hostname}:${server.port}`);
}
