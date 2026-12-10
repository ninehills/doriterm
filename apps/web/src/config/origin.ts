export const FALLBACK_ORIGIN = "https://dori.ninehills.tech";

export interface WebOriginEnv {
  readonly [key: string]: unknown;
  readonly VITE_DORITERM_ORIGIN?: unknown;
  readonly VITE_DORITERM_RELAY_URL?: unknown;
  readonly VITE_DORITERM_TELEMETRY_ENDPOINT?: unknown;
  readonly VITE_DORITERM_GET_ORIGIN?: unknown;
  readonly VITE_DORITERM_PUSH_BRIDGE?: unknown;
}

export interface WebOriginConfig {
  readonly origin: string;
  readonly relayUrl: string;
  readonly telemetryEndpoint: string;
  readonly getOrigin: string;
  readonly pushBridge: string;
  readonly privacyUrl: string;
  readonly telemetryNoticeUrl: string;
}

function readString(env: WebOriginEnv | undefined, key: keyof WebOriginEnv): string | undefined {
  const raw = env?.[key];
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

function normalizeHttpOrigin(value: string | undefined): string | undefined {
  if (value === undefined || !URL.canParse(value)) return undefined;
  const parsed = new URL(value);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
  return parsed.origin;
}

function normalizeWsOrigin(value: string | undefined): string | undefined {
  if (value === undefined || !URL.canParse(value)) return undefined;
  const parsed = new URL(value);
  if (parsed.protocol === "wss:" || parsed.protocol === "ws:") {
    return `${parsed.protocol}//${parsed.host}`;
  }
  if (parsed.protocol === "https:" || parsed.protocol === "http:") {
    const scheme = parsed.protocol === "https:" ? "wss:" : "ws:";
    return `${scheme}//${parsed.host}`;
  }
  return undefined;
}

function httpToWs(origin: string): string {
  return origin.replace(/^http(s?):\/\//, "ws$1://");
}

function browserHttpsOrigin(scope: object): string | undefined {
  const loc: unknown = Reflect.get(scope, "location");
  if (typeof loc !== "object" || loc === null) return undefined;
  const protocol: unknown = Reflect.get(loc, "protocol");
  const origin: unknown = Reflect.get(loc, "origin");
  if (protocol !== "https:" || typeof origin !== "string" || origin === "" || origin === "null") return undefined;
  return normalizeHttpOrigin(origin);
}

export function resolveWebOrigins(
  env: WebOriginEnv | undefined = typeof import.meta.env === "object" ? import.meta.env : undefined,
  scope: object = globalThis,
): WebOriginConfig {
  const origin =
    normalizeHttpOrigin(readString(env, "VITE_DORITERM_ORIGIN")) ?? browserHttpsOrigin(scope) ?? FALLBACK_ORIGIN;
  const relayUrl = normalizeWsOrigin(readString(env, "VITE_DORITERM_RELAY_URL")) ?? httpToWs(origin);
  const telemetryEndpoint = normalizeHttpOrigin(readString(env, "VITE_DORITERM_TELEMETRY_ENDPOINT")) ?? origin;
  const getOrigin = normalizeHttpOrigin(readString(env, "VITE_DORITERM_GET_ORIGIN")) ?? origin;
  const pushBridge = normalizeHttpOrigin(readString(env, "VITE_DORITERM_PUSH_BRIDGE")) ?? origin;
  return {
    origin,
    relayUrl,
    telemetryEndpoint,
    getOrigin,
    pushBridge,
    privacyUrl: `${origin}/privacy/`,
    telemetryNoticeUrl: `${origin}/telemetry/`,
  };
}

export function hostLabel(url: string): string {
  return URL.canParse(url) ? new URL(url).host : url;
}

export const WEB_ORIGINS: WebOriginConfig = resolveWebOrigins();
