import {
  fromBase64Url,
  IDLE_TIMEOUT_MS,
  MAX_ACTIVE_SESSIONS,
  MAX_PENDING_SESSIONS,
  MAX_SESSION_SEND_BYTES,
  MAX_UNACKED_BYTES,
  RELAY_MESSAGE_CAP,
  SESSION_WINDOW_BYTES,
} from "@doriface/relay-client/wire";

export const DEFAULT_PASS_TTL_S = 2_592_000;
export const DEFAULT_PROOF_WINDOW_S = 120;
export const DEFAULT_PASS_REQUEST_S = 60;
export const DEFAULT_PROOF_REPLAY_S = 360;
export const DEFAULT_AUTH_TIMEOUT_MS = 10_000;
export const DEFAULT_PENDING_TIMEOUT_MS = 10_000;
export const DEFAULT_HOLD_WINDOW_MS = 5_000;

export interface RoomLimits {
  readonly maxActiveSessions: number;
  readonly maxPendingSessions: number;
  readonly maxUnackedBytes: number;
  readonly controlReserveBytes: number;
  readonly lightSessionBytes: number;
  readonly maxPendingDataBytes: number;
  readonly creditStepBytes: number;
  readonly sessionWindowBytes: number;
  readonly maxMessageBytes: number;
  readonly maxSessionSendBytes: number;
  readonly authTimeoutMs: number;
  readonly pendingTimeoutMs: number;
  readonly idleTimeoutMs: number;
  readonly holdWindowMs: number;
  readonly passRequestIntervalMs: number;
}

export interface PairSlotLimits {
  readonly ttlMs: number;
  readonly maxLookups: number;
  readonly maxLookupsPerSource: number;
  readonly maxSessions: number;
  readonly maxSessionsPerSource: number;
}

export interface RateLimitsConfig {
  readonly connectLimit: number;
  readonly connectPeriodMs: number;
  readonly pairLimit: number;
  readonly pairPeriodMs: number;
  readonly restorePerMinute: number;
  readonly restoreMinuteMs: number;
  readonly restorePerDay: number;
  readonly restoreDayMs: number;
}

export interface PassKeyRing {
  readonly activeKid: number;
  readonly keys: ReadonlyMap<number, Uint8Array>;
}

export interface PassPolicy {
  readonly mode: "on" | "off" | "misconfigured";
  readonly keysUnavailable: boolean;
  readonly configuredKeys: PassKeyRing | undefined;
  readonly ttlSeconds: number;
  readonly proofWindowSeconds: number;
  readonly requestIntervalSeconds: number;
  readonly replayWindowSeconds: number;
}

export interface RelayConfig {
  readonly version: string;
  readonly countsSync: boolean;
  readonly logProven: boolean;
  readonly statsToken: string | undefined;
  readonly pass: PassPolicy;
  readonly room: RoomLimits;
  readonly pairSlot: PairSlotLimits;
  readonly rates: RateLimitsConfig;
}

function parseIntInRange(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  if (!/^\d+$/.test(raw.trim())) return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isSafeInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function parsePassKeys(
  rawKeys: string | undefined,
  rawKid: string | undefined,
): PassKeyRing | "misconfigured" | undefined {
  if (rawKeys === undefined || rawKeys.trim() === "") return undefined;
  const keys = new Map<number, Uint8Array>();
  for (const part of rawKeys.split(",")) {
    const trimmed = part.trim();
    if (trimmed === "") continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) return "misconfigured";
    const kidText = trimmed.slice(0, colon).trim();
    const secretText = trimmed.slice(colon + 1).trim();
    if (!/^\d+$/.test(kidText)) return "misconfigured";
    const kid = Number(kidText);
    if (!Number.isInteger(kid) || kid < 1 || kid > 255) return "misconfigured";
    const secret = fromBase64Url(secretText);
    if (secret === undefined || secret.byteLength < 16) return "misconfigured";
    keys.set(kid, secret);
  }
  if (keys.size === 0) return "misconfigured";
  const activeKid =
    rawKid !== undefined && /^\d+$/.test(rawKid.trim()) ? Number(rawKid.trim()) : Math.max(...keys.keys());
  if (!keys.has(activeKid)) return "misconfigured";
  return { activeKid, keys };
}

export function parseRelayConfig(env: Readonly<Record<string, string | undefined>>): RelayConfig {
  const versionRaw = env["VERSION"]?.trim();
  const version = versionRaw !== undefined && versionRaw.length > 0 ? versionRaw : "0.0.0";
  const passesOff = env["PASSES"]?.trim().toLowerCase() === "off";
  const parsedKeys = passesOff ? undefined : parsePassKeys(env["PASS_KEYS"], env["PASS_KID"]);
  const passMode: PassPolicy["mode"] = passesOff ? "off" : parsedKeys === "misconfigured" ? "misconfigured" : "on";
  const ttlSeconds = parseIntInRange(env["PASS_TTL_S"], DEFAULT_PASS_TTL_S, 0, DEFAULT_PASS_TTL_S);
  const proofWindowSeconds = parseIntInRange(env["PROOF_WINDOW_S"], DEFAULT_PROOF_WINDOW_S, 1, DEFAULT_PROOF_WINDOW_S);
  const requestIntervalSeconds = parseIntInRange(
    env["PASS_REQUEST_S"],
    DEFAULT_PASS_REQUEST_S,
    1,
    DEFAULT_PASS_REQUEST_S,
  );
  const statsTokenRaw = env["RELAY_STATS_TOKEN"]?.trim();

  return {
    version,
    countsSync: env["COUNTS_SYNC"] === "1",
    logProven: env["LOG_PROVEN"] === "on",
    statsToken: statsTokenRaw !== undefined && statsTokenRaw.length > 0 ? statsTokenRaw : undefined,
    pass: {
      mode: passMode,
      keysUnavailable: env["PASS_KEYS_UNAVAILABLE"] === "1",
      configuredKeys: parsedKeys === "misconfigured" ? undefined : parsedKeys,
      ttlSeconds,
      proofWindowSeconds,
      requestIntervalSeconds,
      replayWindowSeconds: DEFAULT_PROOF_REPLAY_S,
    },
    room: {
      maxActiveSessions: MAX_ACTIVE_SESSIONS,
      maxPendingSessions: MAX_PENDING_SESSIONS,
      maxUnackedBytes: MAX_UNACKED_BYTES,
      controlReserveBytes: 64 * 1024,
      lightSessionBytes: 16 * 1024,
      maxPendingDataBytes: 64 * 1024,
      creditStepBytes: 64 * 1024,
      sessionWindowBytes: SESSION_WINDOW_BYTES,
      maxMessageBytes: RELAY_MESSAGE_CAP,
      maxSessionSendBytes: MAX_SESSION_SEND_BYTES,
      authTimeoutMs: parseIntInRange(env["AUTH_TIMEOUT_MS"], DEFAULT_AUTH_TIMEOUT_MS, 50, 600_000),
      pendingTimeoutMs: parseIntInRange(env["PENDING_TIMEOUT_MS"], DEFAULT_PENDING_TIMEOUT_MS, 50, 600_000),
      idleTimeoutMs: parseIntInRange(env["IDLE_TIMEOUT_MS"], IDLE_TIMEOUT_MS, 50, 3_600_000),
      holdWindowMs: parseIntInRange(env["HOLD_WINDOW_MS"], DEFAULT_HOLD_WINDOW_MS, 0, 60_000),
      passRequestIntervalMs: requestIntervalSeconds * 1000,
    },
    pairSlot: {
      ttlMs: 10 * 60 * 1000,
      maxLookups: 10,
      maxLookupsPerSource: 3,
      maxSessions: 10,
      maxSessionsPerSource: 3,
    },
    rates: {
      connectLimit: 60,
      connectPeriodMs: 60_000,
      pairLimit: 20,
      pairPeriodMs: 60_000,
      restorePerMinute: 5,
      restoreMinuteMs: 60_000,
      restorePerDay: 30,
      restoreDayMs: 86_400_000,
    },
  };
}
