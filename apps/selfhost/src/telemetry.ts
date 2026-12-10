import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  DORITERM_PRODUCT,
  TELEMETRY_SCHEMA,
  validateEvent,
  validateResource,
} from "../../../packages/telemetry-schema/src/index.ts";
import { jsonResponse, methodNotAllowed, readBoundedBytes, textResponse, verifyBearerToken } from "./http-utils.ts";

export const MAX_OTLP_BODY_BYTES = 256 * 1024;
const HEX_64 = /^[0-9a-f]{64}$/u;
const SCOPE_VERSION_PATTERN = new RegExp(TELEMETRY_SCHEMA.scope.version, "u");
const FORGET_DEADLINE_DAYS = 30;

export interface TelemetryCollectorOptions {
  readonly dbPath: string;
  readonly statsToken: string | undefined;
  readonly now?: (() => number) | undefined;
}

export interface TelemetryStats {
  readonly registrations: number;
  readonly totalEvents: number;
  readonly last24hEvents: number;
  readonly byEvent: Readonly<Record<string, number>>;
  readonly bySurface: Readonly<Record<string, number>>;
  readonly byTraffic: Readonly<Record<string, number>>;
  readonly oldestEventAt: string | null;
  readonly newestEventAt: string | null;
}

export interface TelemetryCollector {
  handleFetch(request: Request): Promise<Response | undefined>;
  readStats(): TelemetryStats;
  close(): void;
}

type Primitive = string | number | boolean;

interface AcceptedEventRow {
  readonly uid: string;
  readonly installHash: string;
  readonly eventName: string;
  readonly surface: string;
  readonly serviceVersion: string;
  readonly traffic: string;
  readonly eventTimeMs: number;
  readonly receivedAt: string;
  readonly resourceJson: string;
  readonly attributesJson: string;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeOtlpAnyValue(value: unknown): Primitive | undefined {
  if (!isRecord(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== 1) return undefined;
  if (typeof value["stringValue"] === "string") return value["stringValue"];
  if (typeof value["boolValue"] === "boolean") return value["boolValue"];
  if (typeof value["doubleValue"] === "number" && Number.isFinite(value["doubleValue"])) {
    return value["doubleValue"];
  }
  const intRaw = value["intValue"];
  if (typeof intRaw === "number" && Number.isInteger(intRaw)) return intRaw;
  if (typeof intRaw === "string" && /^-?\d+$/u.test(intRaw)) {
    const parsed = Number(intRaw);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return undefined;
}

function decodeOtlpAttributes(raw: unknown): Record<string, Primitive> | null {
  if (raw === undefined) return {};
  if (!Array.isArray(raw)) return null;
  const result: Record<string, Primitive> = {};
  for (const item of raw) {
    if (!isRecord(item) || typeof item["key"] !== "string" || item["key"] === "") return null;
    const decoded = decodeOtlpAnyValue(item["value"]);
    if (decoded === undefined) return null;
    result[item["key"]] = decoded;
  }
  return result;
}

function parseTimeUnixNanoMs(raw: unknown, fallbackMs: number): number {
  if (typeof raw !== "string" && typeof raw !== "number") return fallbackMs;
  const text = String(raw);
  if (!/^\d+$/u.test(text)) return fallbackMs;
  try {
    const ms = Number(BigInt(text) / 1_000_000n);
    return Number.isSafeInteger(ms) && ms >= 0 ? ms : fallbackMs;
  } catch {
    return fallbackMs;
  }
}

function validateScope(rawScope: unknown): string | undefined {
  if (rawScope === undefined) return undefined;
  if (!isRecord(rawScope)) return "scope must be an object";
  const name = rawScope["name"];
  const version = rawScope["version"];
  if (typeof name !== "string" || !TELEMETRY_SCHEMA.scope.name.includes(name)) {
    return `invalid scope.name ${String(name)}`;
  }
  if (version !== undefined && (typeof version !== "string" || !SCOPE_VERSION_PATTERN.test(version))) {
    return `invalid scope.version ${String(version)}`;
  }
  return undefined;
}

function initDatabase(dbPath: string): Database {
  if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath, { create: true });
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS registrations (
      install_hash TEXT PRIMARY KEY,
      product TEXT NOT NULL,
      ingest_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uid TEXT NOT NULL,
      install_hash TEXT NOT NULL,
      event_name TEXT NOT NULL,
      surface TEXT NOT NULL,
      service_version TEXT NOT NULL,
      traffic TEXT NOT NULL,
      event_time_ms INTEGER NOT NULL,
      received_at TEXT NOT NULL,
      resource_json TEXT NOT NULL,
      attributes_json TEXT NOT NULL,
      UNIQUE(install_hash, uid)
    );
    CREATE INDEX IF NOT EXISTS idx_events_install_hash ON events(install_hash);
    CREATE INDEX IF NOT EXISTS idx_events_event_name ON events(event_name);
    CREATE INDEX IF NOT EXISTS idx_events_received_at ON events(received_at);
  `);
  return db;
}

export function createTelemetryCollector(options: TelemetryCollectorOptions): TelemetryCollector {
  const now = options.now ?? Date.now;
  const db = initDatabase(options.dbPath);

  const selectByHash = db.query<{ ingest_key: string }, [string]>(
    "SELECT ingest_key FROM registrations WHERE install_hash = ?",
  );
  const selectByKey = db.query<{ install_hash: string; product: string }, [string]>(
    "SELECT install_hash, product FROM registrations WHERE ingest_key = ?",
  );
  const insertRegistration = db.query<void, [string, string, string, string]>(
    "INSERT OR IGNORE INTO registrations (install_hash, product, ingest_key, created_at) VALUES (?, ?, ?, ?)",
  );
  const insertEvent = db.query<void, [string, string, string, string, string, string, number, string, string, string]>(
    `INSERT OR IGNORE INTO events (
      uid, install_hash, event_name, surface, service_version, traffic,
      event_time_ms, received_at, resource_json, attributes_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const deleteEvents = db.query<void, [string, string]>(
    "DELETE FROM events WHERE install_hash = ? OR install_hash = ?",
  );
  const deleteRegistrations = db.query<void, [string, string]>(
    "DELETE FROM registrations WHERE install_hash = ? OR install_hash = ?",
  );

  const insertBatchTx = db.transaction((rows: readonly AcceptedEventRow[]) => {
    for (const row of rows) {
      insertEvent.run(
        row.uid,
        row.installHash,
        row.eventName,
        row.surface,
        row.serviceVersion,
        row.traffic,
        row.eventTimeMs,
        row.receivedAt,
        row.resourceJson,
        row.attributesJson,
      );
    }
  });

  const forgetTx = db.transaction((primaryHash: string, rawId: string) => {
    deleteEvents.run(primaryHash, rawId);
    deleteRegistrations.run(primaryHash, rawId);
  });

  async function handleRegister(request: Request): Promise<Response> {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const raw = await readBoundedBytes(request, 8 * 1024);
    if (raw === "too_large") return jsonResponse({ error: "payload too large" }, 413);
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return jsonResponse({ error: "invalid JSON" }, 400);
    }
    if (!isRecord(parsed)) return jsonResponse({ error: "body must be an object" }, 400);
    const product = parsed["product"];
    const installHash = parsed["install_hash"];
    if (product !== DORITERM_PRODUCT) {
      return jsonResponse({ error: `unsupported product: ${String(product)}` }, 400);
    }
    if (typeof installHash !== "string" || !HEX_64.test(installHash)) {
      return jsonResponse({ error: "invalid install_hash" }, 400);
    }
    const existing = selectByHash.get(installHash);
    if (existing !== null) return jsonResponse({ key: existing.ingest_key }, 200);

    const key = `dori_${randomBytes(24).toString("hex")}`;
    insertRegistration.run(installHash, product, key, new Date(now()).toISOString());
    const stored = selectByHash.get(installHash);
    return jsonResponse({ key: stored?.ingest_key ?? key }, 200);
  }

  async function handleLogs(request: Request): Promise<Response> {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const ingestKey = request.headers.get("x-omo-ingest-key")?.trim() ?? "";
    if (ingestKey === "") return jsonResponse({ error: "missing ingest key" }, 401);
    const registration = selectByKey.get(ingestKey);
    if (registration === null) return jsonResponse({ error: "invalid ingest key" }, 401);

    const raw = await readBoundedBytes(request, MAX_OTLP_BODY_BYTES);
    if (raw === "too_large") return jsonResponse({ error: "payload exceeds 256KB limit" }, 413);
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return jsonResponse({ error: "invalid JSON" }, 400);
    }
    if (!isRecord(payload) || !Array.isArray(payload["resourceLogs"])) {
      return jsonResponse({ error: "missing resourceLogs array" }, 400);
    }

    const accepted: AcceptedEventRow[] = [];
    const errors: string[] = [];
    let rejected = 0;
    const nowMs = now();
    const receivedAt = new Date(nowMs).toISOString();

    for (const resourceLog of payload["resourceLogs"]) {
      if (!isRecord(resourceLog)) {
        return jsonResponse({ error: "resourceLogs entry must be an object" }, 400);
      }
      const resourceObj = resourceLog["resource"];
      const resourceAttrs = decodeOtlpAttributes(isRecord(resourceObj) ? resourceObj["attributes"] : undefined);
      if (resourceAttrs === null) {
        return jsonResponse({ error: "malformed resource attributes" }, 400);
      }
      const resourceVerdict = validateResource(resourceAttrs);
      if (!resourceVerdict.ok) {
        return jsonResponse({ error: "invalid resource attributes", errors: resourceVerdict.errors }, 400);
      }
      if (resourceAttrs["omo.install.hash"] !== registration.install_hash) {
        return jsonResponse({ error: "resource install_hash does not match ingest key" }, 400);
      }

      const scopeLogs = resourceLog["scopeLogs"];
      if (!Array.isArray(scopeLogs)) {
        return jsonResponse({ error: "missing scopeLogs array" }, 400);
      }
      const resourceJson = JSON.stringify(resourceAttrs);
      const surface = String(resourceAttrs["omo.surface"]);
      const serviceVersion = String(resourceAttrs["service.version"]);

      for (const scopeLog of scopeLogs) {
        if (!isRecord(scopeLog)) {
          return jsonResponse({ error: "scopeLogs entry must be an object" }, 400);
        }
        const scopeErr = validateScope(scopeLog["scope"]);
        if (scopeErr !== undefined) {
          return jsonResponse({ error: scopeErr }, 400);
        }
        const records = scopeLog["logRecords"];
        if (!Array.isArray(records)) {
          return jsonResponse({ error: "missing logRecords array" }, 400);
        }
        for (const record of records) {
          if (!isRecord(record)) {
            rejected += 1;
            errors.push("logRecord must be an object");
            continue;
          }
          if (record["body"] !== undefined && record["body"] !== null) {
            rejected += 1;
            errors.push("logRecord body is disallowed");
            continue;
          }
          const eventName = record["eventName"];
          if (typeof eventName !== "string" || eventName === "") {
            rejected += 1;
            errors.push("missing eventName");
            continue;
          }
          const eventAttrs = decodeOtlpAttributes(record["attributes"]);
          if (eventAttrs === null) {
            rejected += 1;
            errors.push(`${eventName}: malformed attributes`);
            continue;
          }
          const eventVerdict = validateEvent(eventName, eventAttrs);
          if (!eventVerdict.ok) {
            rejected += 1;
            errors.push(...eventVerdict.errors);
            continue;
          }
          accepted.push({
            uid: String(eventAttrs["log.record.uid"]),
            installHash: registration.install_hash,
            eventName,
            surface,
            serviceVersion,
            traffic: String(eventAttrs["omo.traffic"]),
            eventTimeMs: parseTimeUnixNanoMs(record["timeUnixNano"] ?? record["observedTimeUnixNano"], nowMs),
            receivedAt,
            resourceJson,
            attributesJson: JSON.stringify(eventAttrs),
          });
        }
      }
    }

    if (accepted.length === 0 && rejected > 0) {
      return jsonResponse({ error: "all telemetry events rejected", errors }, 400);
    }
    if (accepted.length > 0) {
      insertBatchTx(accepted);
    }
    if (rejected > 0) {
      return jsonResponse(
        {
          partialSuccess: {
            rejectedLogRecords: rejected,
            errorMessage: errors.slice(0, 5).join("; "),
          },
        },
        200,
      );
    }
    return jsonResponse({}, 200);
  }

  async function handleForget(request: Request): Promise<Response> {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const raw = await readBoundedBytes(request, 8 * 1024);
    if (raw === "too_large") return jsonResponse({ error: "payload too large" }, 413);
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return jsonResponse({ error: "invalid JSON" }, 400);
    }
    if (!isRecord(parsed)) return jsonResponse({ error: "body must be an object" }, 400);
    const installId = parsed["install_id"];
    if (typeof installId !== "string" || !HEX_64.test(installId)) {
      return jsonResponse({ error: "invalid install_id" }, 400);
    }
    // Clients store sha256(install_id) as install_hash; matching both covers direct hash callers too.
    forgetTx(sha256Hex(installId), installId);
    return jsonResponse({ ok: true, deadline_days: FORGET_DEADLINE_DAYS }, 202);
  }

  function readStats(): TelemetryStats {
    const regRow = db.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM registrations").get();
    const totalRow = db
      .query<{ count: number; oldest: string | null; newest: string | null }, []>(
        "SELECT COUNT(*) AS count, MIN(received_at) AS oldest, MAX(received_at) AS newest FROM events",
      )
      .get();
    const sinceIso = new Date(now() - 24 * 60 * 60 * 1000).toISOString();
    const last24hRow = db
      .query<{ count: number }, [string]>("SELECT COUNT(*) AS count FROM events WHERE received_at >= ?")
      .get(sinceIso);

    const byEvent: Record<string, number> = {};
    for (const row of db
      .query<{ event_name: string; count: number }, []>(
        "SELECT event_name, COUNT(*) AS count FROM events GROUP BY event_name ORDER BY event_name",
      )
      .all()) {
      byEvent[row.event_name] = row.count;
    }

    const bySurface: Record<string, number> = {};
    for (const row of db
      .query<{ surface: string; count: number }, []>(
        "SELECT surface, COUNT(*) AS count FROM events GROUP BY surface ORDER BY surface",
      )
      .all()) {
      bySurface[row.surface] = row.count;
    }

    const byTraffic: Record<string, number> = {};
    for (const row of db
      .query<{ traffic: string; count: number }, []>(
        "SELECT traffic, COUNT(*) AS count FROM events GROUP BY traffic ORDER BY traffic",
      )
      .all()) {
      byTraffic[row.traffic] = row.count;
    }

    return {
      registrations: regRow?.count ?? 0,
      totalEvents: totalRow?.count ?? 0,
      last24hEvents: last24hRow?.count ?? 0,
      byEvent,
      bySurface,
      byTraffic,
      oldestEventAt: totalRow?.oldest ?? null,
      newestEventAt: totalRow?.newest ?? null,
    };
  }

  function handleStats(request: Request): Response {
    if (!verifyBearerToken(request.headers.get("Authorization"), options.statsToken)) {
      return textResponse(404, "not found");
    }
    if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET, HEAD");
    const body = JSON.stringify(readStats());
    return new Response(request.method === "HEAD" ? null : body, {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    });
  }

  return {
    async handleFetch(request: Request): Promise<Response | undefined> {
      const { pathname } = new URL(request.url);
      if (pathname === "/v1/register") return handleRegister(request);
      if (pathname === "/v1/logs") return handleLogs(request);
      if (pathname === "/v1/forget") return handleForget(request);
      if (pathname === "/stats/telemetry") return handleStats(request);
      return undefined;
    },
    readStats,
    close(): void {
      db.close();
    },
  };
}
