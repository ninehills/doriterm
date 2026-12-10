import { fromBase64Url, toBase64Url, type TrafficClass } from "@doriface/relay-client/wire";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import type { SqlPort } from "./sql.ts";

const HLL_BITS = 10;
const HLL_M = 1 << HLL_BITS;
const HLL_ALPHA = 0.7213 / (1 + 1.079 / HLL_M);
const encoder = new TextEncoder();

export type CountMetric = "host" | "reached" | "device";

export interface RelayStatsSummary {
  readonly days: readonly {
    readonly day: string;
    readonly bucket: string;
    readonly hosts: number;
    readonly reached: number;
    readonly devices: number;
    readonly toHostBytes: number;
    readonly toClientBytes: number;
  }[];
  readonly pools: {
    readonly month: string;
    readonly multiHostPools: number;
    readonly singleHostPools: number;
    readonly keyedHosts: number;
    readonly minSize: number;
    readonly medianSize: number;
    readonly maxSize: number;
  };
}

function utcDayOf(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function utcMonthOf(day: string): string {
  return day.slice(0, 7);
}

function utcDayOfMonth(day: string): number {
  return Number(day.slice(8, 10));
}

function previousMonthOf(month: string): string {
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  if (m === 1) return `${String(year - 1).padStart(4, "0")}-12`;
  return `${String(year).padStart(4, "0")}-${String(m - 1).padStart(2, "0")}`;
}

function trafficPrefix(traffic: TrafficClass | undefined): string {
  return traffic === undefined ? "" : `${traffic}:`;
}

function trafficBucket(traffic: TrafficClass | undefined): string {
  return traffic ?? "";
}

function hllRegisterAndRank(hash: Uint8Array): readonly [number, number] {
  const view = new DataView(hash.buffer, hash.byteOffset, hash.byteLength);
  const hi = view.getUint32(0);
  const lo = view.getUint32(4);
  const reg = hi >>> (32 - HLL_BITS);
  const remainingHi = (hi << HLL_BITS) >>> 0;
  let lz = 0;
  if (remainingHi !== 0) {
    lz = Math.clz32(remainingHi);
  } else {
    lz = 32 - HLL_BITS + Math.clz32(lo);
  }
  return [reg, Math.min(64 - HLL_BITS + 1, lz + 1)];
}

function estimateHll(registers: readonly number[]): number {
  let sum = 0;
  let zeros = 0;
  for (let i = 0; i < HLL_M; i++) {
    const val = registers[i] ?? 0;
    if (val === 0) zeros += 1;
    sum += 2 ** -val;
  }
  const raw = (HLL_ALPHA * HLL_M * HLL_M) / sum;
  if (raw <= 2.5 * HLL_M && zeros > 0) return Math.round(HLL_M * Math.log(HLL_M / zeros));
  return Math.round(raw);
}

export class CountsEngine {
  readonly #sql: SqlPort;
  readonly #salts = new Map<string, Uint8Array>();
  #lastCleanupMonth = "";

  constructor(sql: SqlPort) {
    this.#sql = sql;
    this.#sql.exec(
      "CREATE TABLE IF NOT EXISTS registers (sketch TEXT NOT NULL, reg INTEGER NOT NULL, val INTEGER NOT NULL, PRIMARY KEY (sketch, reg))",
    );
    this.#sql.exec(
      "CREATE TABLE IF NOT EXISTS forwarded_bytes (day TEXT NOT NULL, bucket TEXT NOT NULL, to_host INTEGER NOT NULL DEFAULT 0, to_client INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, bucket))",
    );
    this.#sql.exec("CREATE TABLE IF NOT EXISTS monthly_salts (month TEXT PRIMARY KEY, salt TEXT NOT NULL)");
    this.#sql.exec(
      "CREATE TABLE IF NOT EXISTS mesh_pools (month TEXT NOT NULL, host_pseudo TEXT NOT NULL, pool_id TEXT NOT NULL, first_day TEXT NOT NULL, last_day TEXT NOT NULL, PRIMARY KEY (month, host_pseudo))",
    );
  }

  recordSketch(metric: CountMetric, subject: string, traffic: TrafficClass | undefined, nowMs: number): void {
    const day = utcDayOf(nowMs);
    const month = utcMonthOf(day);
    this.#maybePurgeOldMonths(day, month);
    const salt = this.#saltFor(month);
    const digest = hmac(sha256, salt, encoder.encode(`${metric}|${subject}`));
    const [reg, val] = hllRegisterAndRank(digest);
    const sketch = `${trafficPrefix(traffic)}${metric}|d:${day}`;
    this.#sql.exec(
      "INSERT INTO registers (sketch, reg, val) VALUES (?, ?, ?) ON CONFLICT(sketch, reg) DO UPDATE SET val = MAX(val, excluded.val)",
      sketch,
      reg,
      val,
    );
  }

  recordBytes(traffic: TrafficClass | undefined, toHost: number, toClient: number, nowMs: number): void {
    if (toHost <= 0 && toClient <= 0) return;
    const day = utcDayOf(nowMs);
    const bucket = trafficBucket(traffic);
    this.#sql.exec(
      "INSERT INTO forwarded_bytes (day, bucket, to_host, to_client) VALUES (?, ?, ?, ?) ON CONFLICT(day, bucket) DO UPDATE SET to_host = to_host + excluded.to_host, to_client = to_client + excluded.to_client",
      day,
      bucket,
      toHost,
      toClient,
    );
  }

  recordMeshPair(proverHostId: string, targetHostId: string, traffic: TrafficClass | undefined, nowMs: number): void {
    if (traffic !== undefined) return;
    const day = utcDayOf(nowMs);
    const month = utcMonthOf(day);
    this.#maybePurgeOldMonths(day, month);
    const salt = this.#saltFor(month);
    const a = toBase64Url(hmac(sha256, salt, encoder.encode(`pool|${proverHostId}`)).subarray(0, 16));
    const b = toBase64Url(hmac(sha256, salt, encoder.encode(`pool|${targetHostId}`)).subarray(0, 16));

    const existingA = this.#poolOf(month, a);
    const existingB = this.#poolOf(month, b);

    if (existingA === undefined && existingB === undefined) {
      const poolId = a < b ? a : b;
      this.#upsertPoolMember(month, a, poolId, day);
      if (b !== a) this.#upsertPoolMember(month, b, poolId, day);
      return;
    }
    if (existingA !== undefined && existingB === undefined) {
      this.#upsertPoolMember(month, a, existingA, day);
      this.#upsertPoolMember(month, b, existingA, day);
      return;
    }
    if (existingA === undefined && existingB !== undefined) {
      this.#upsertPoolMember(month, a, existingB, day);
      this.#upsertPoolMember(month, b, existingB, day);
      return;
    }
    if (existingA !== undefined && existingB !== undefined) {
      const kept = existingA <= existingB ? existingA : existingB;
      const merged = existingA <= existingB ? existingB : existingA;
      if (kept !== merged) {
        this.#sql.exec("UPDATE mesh_pools SET pool_id = ? WHERE month = ? AND pool_id = ?", kept, month, merged);
      }
      this.#upsertPoolMember(month, a, kept, day);
      this.#upsertPoolMember(month, b, kept, day);
    }
  }

  summary(nowMs: number): RelayStatsSummary {
    const today = utcDayOf(nowMs);
    const month = utcMonthOf(today);
    const sketchRows = this.#sql.exec("SELECT sketch, reg, val FROM registers");
    const sketches = new Map<string, number[]>();
    for (const row of sketchRows) {
      const sketch = typeof row["sketch"] === "string" ? row["sketch"] : undefined;
      const reg = typeof row["reg"] === "number" ? row["reg"] : undefined;
      const val = typeof row["val"] === "number" ? row["val"] : undefined;
      if (sketch === undefined || reg === undefined || val === undefined) continue;
      let regs = sketches.get(sketch);
      if (regs === undefined) {
        regs = Array.from({ length: HLL_M }, () => 0);
        sketches.set(sketch, regs);
      }
      regs[reg] = Math.max(regs[reg] ?? 0, val);
    }

    const dayBuckets = new Map<
      string,
      {
        day: string;
        bucket: string;
        hosts: number;
        reached: number;
        devices: number;
        toHostBytes: number;
        toClientBytes: number;
      }
    >();
    const ensureEntry = (day: string, bucket: string) => {
      const key = `${day}|${bucket}`;
      let entry = dayBuckets.get(key);
      if (entry === undefined) {
        entry = { day, bucket, hosts: 0, reached: 0, devices: 0, toHostBytes: 0, toClientBytes: 0 };
        dayBuckets.set(key, entry);
      }
      return entry;
    };

    for (const [sketch, regs] of sketches) {
      const match = /^(?:(test|internal):)?(host|reached|device)\|d:(\d{4}-\d{2}-\d{2})$/.exec(sketch);
      if (match === null) continue;
      const bucket = match[1] ?? "";
      const metric = match[2];
      const day = match[3] ?? "";
      const entry = ensureEntry(day, bucket);
      const estimate = estimateHll(regs);
      if (metric === "host") entry.hosts = estimate;
      else if (metric === "reached") entry.reached = estimate;
      else if (metric === "device") entry.devices = estimate;
    }

    const byteRows = this.#sql.exec("SELECT day, bucket, to_host, to_client FROM forwarded_bytes");
    for (const row of byteRows) {
      const day = typeof row["day"] === "string" ? row["day"] : undefined;
      const bucket = typeof row["bucket"] === "string" ? row["bucket"] : undefined;
      if (day === undefined || bucket === undefined) continue;
      const entry = ensureEntry(day, bucket);
      entry.toHostBytes = typeof row["to_host"] === "number" ? row["to_host"] : 0;
      entry.toClientBytes = typeof row["to_client"] === "number" ? row["to_client"] : 0;
    }

    const poolRows = this.#sql.exec(
      "SELECT pool_id, COUNT(*) AS size FROM mesh_pools WHERE month = ? GROUP BY pool_id",
      month,
    );
    const sizes: number[] = [];
    let singleHostPools = 0;
    let multiHostPools = 0;
    let keyedHosts = 0;
    for (const row of poolRows) {
      const size = typeof row["size"] === "number" ? row["size"] : 0;
      if (size <= 0) continue;
      keyedHosts += size;
      if (size === 1) singleHostPools += 1;
      else {
        multiHostPools += 1;
        sizes.push(size);
      }
    }
    sizes.sort((a, b) => a - b);
    const medianSize = sizes.length === 0 ? 0 : (sizes[Math.floor(sizes.length / 2)] ?? 0);

    return {
      days: [...dayBuckets.values()].toSorted((a, b) => a.day.localeCompare(b.day) || a.bucket.localeCompare(b.bucket)),
      pools: {
        month,
        multiHostPools,
        singleHostPools,
        keyedHosts,
        minSize: sizes[0] ?? 0,
        medianSize,
        maxSize: sizes.at(-1) ?? 0,
      },
    };
  }

  #poolOf(month: string, hostPseudo: string): string | undefined {
    const rows = this.#sql.exec(
      "SELECT pool_id FROM mesh_pools WHERE month = ? AND host_pseudo = ?",
      month,
      hostPseudo,
    );
    const first = rows[0];
    return typeof first?.["pool_id"] === "string" ? first["pool_id"] : undefined;
  }

  #upsertPoolMember(month: string, hostPseudo: string, poolId: string, day: string): void {
    this.#sql.exec(
      "INSERT INTO mesh_pools (month, host_pseudo, pool_id, first_day, last_day) VALUES (?, ?, ?, ?, ?) ON CONFLICT(month, host_pseudo) DO UPDATE SET pool_id = excluded.pool_id, last_day = excluded.last_day",
      month,
      hostPseudo,
      poolId,
      day,
      day,
    );
  }

  #saltFor(month: string): Uint8Array {
    const cached = this.#salts.get(month);
    if (cached !== undefined) return cached;
    const rows = this.#sql.exec("SELECT salt FROM monthly_salts WHERE month = ?", month);
    const raw = typeof rows[0]?.["salt"] === "string" ? fromBase64Url(rows[0]["salt"]) : undefined;
    if (raw !== undefined) {
      this.#salts.set(month, raw);
      return raw;
    }
    const fresh = crypto.getRandomValues(new Uint8Array(32));
    this.#sql.exec("INSERT OR IGNORE INTO monthly_salts (month, salt) VALUES (?, ?)", month, toBase64Url(fresh));
    const stored = this.#sql.exec("SELECT salt FROM monthly_salts WHERE month = ?", month);
    const resolved = typeof stored[0]?.["salt"] === "string" ? (fromBase64Url(stored[0]["salt"]) ?? fresh) : fresh;
    this.#salts.set(month, resolved);
    return resolved;
  }

  #maybePurgeOldMonths(day: string, month: string): void {
    // Contract: previous month's salt and mesh_pools are destroyed on day 7 of the following month.
    if (utcDayOfMonth(day) < 7 || this.#lastCleanupMonth === month) return;
    this.#lastCleanupMonth = month;
    const prev = previousMonthOf(month);
    this.#sql.exec("DELETE FROM monthly_salts WHERE month <= ?", prev);
    this.#sql.exec("DELETE FROM mesh_pools WHERE month <= ?", prev);
    for (const key of this.#salts.keys()) {
      if (key <= prev) this.#salts.delete(key);
    }
  }
}
