import { DEFAULT_RELAY_URL, pairingWebOrigin } from "@doriface/crypto";
import type { MultipathPolicy } from "@doriface/relay-client";
import { DEFAULT_PUSH_SERVICES } from "./push/deliver.ts";

type Env = Readonly<Record<string, string | undefined>>;

export const DEFAULT_DIRECT_LISTEN = "0.0.0.0:0";

export const HOST_MULTIPATH_POLICY: MultipathPolicy = {
  initialProbeDelayMs: 500,
  backoffMs: [15_000, 30_000, 60_000],
  pingCount: 3,
  pingIntervalMs: 100,
  probeTimeoutMs: 2_000,
  switchTimeoutMs: 5_000,
  rttAdvantageMs: 5,
  fastDirectRttMs: 15,
};

export function relayUrlFromEnv(env: Env): string {
  const given = env["DORIFACE_RELAY_URL"]?.trim();
  return given === undefined || given === "" ? DEFAULT_RELAY_URL : given;
}

export function directListenFromEnv(env: Env): string | undefined {
  const given = env["DORIFACE_DIRECT_LISTEN"]?.trim();
  return given === undefined || given === "" ? undefined : given;
}

export function normalizeAdvertiseUrl(value: string, option = "--advertise-url"): string {
  const trimmed = value.trim();
  if (!URL.canParse(trimmed)) throw new Error(`${option} wants a ws:// or wss:// URL, got ${JSON.stringify(value)}`);
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error(`${option} wants a ws:// or wss:// URL, got ${JSON.stringify(value)}`);
  }
  if (parsed.search !== "" || parsed.hash !== "" || parsed.username !== "" || parsed.password !== "") {
    throw new Error(`${option} must not contain credentials, query or fragment: ${JSON.stringify(value)}`);
  }
  if (parsed.pathname === "" || parsed.pathname === "/") parsed.pathname = "/v1/e2ee";
  if (parsed.pathname !== "/v1/e2ee") {
    throw new Error(`${option} path must be /v1/e2ee, got ${JSON.stringify(value)}`);
  }
  return parsed.href;
}

export function parseAdvertiseUrls(values: readonly string[], option = "--advertise-url"): readonly string[] {
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const raw of values) {
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (trimmed === "") continue;
      const normalized = normalizeAdvertiseUrl(trimmed, option);
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      urls.push(normalized);
    }
  }
  return urls;
}

export function advertiseUrlsFromEnv(env: Env): readonly string[] {
  const given = env["DORIFACE_ADVERTISE_URL"]?.trim();
  if (given === undefined || given === "") return [];
  return parseAdvertiseUrls([given], "DORIFACE_ADVERTISE_URL");
}

export function webOriginFromEnv(env: Env): string | undefined {
  const given = env["DORIFACE_WEB_ORIGIN"]?.trim();
  if (given === undefined || given === "") return undefined;
  return pairingWebOrigin(given);
}

/** Parses comma-separated hostnames (or origins) from `DORIFACE_PUSH_SERVICES`; defaults to `DEFAULT_PUSH_SERVICES`. */
export function pushServicesFromEnv(env: Env): readonly string[] {
  const given = env["DORIFACE_PUSH_SERVICES"]?.trim();
  if (given === undefined || given === "") return DEFAULT_PUSH_SERVICES;
  const hosts = given
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "")
    .map((item) => (URL.canParse(item) ? new URL(item).hostname : item).toLowerCase());
  return hosts.length === 0 ? DEFAULT_PUSH_SERVICES : hosts;
}
