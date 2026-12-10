import {
  HOST_ID_PATTERN,
  PAIR_SLOT_PATTERN,
  parseTrafficClass,
  PROOF_QUERY,
  TRAFFIC_QUERY,
  type TrafficClass,
} from "@doriface/relay-client/wire";
import type { PassHealthFields } from "./pass-authority.ts";
import { timingSafeEqualText } from "./sql.ts";

export type RelayRoute =
  | { readonly kind: "healthz"; readonly method: "GET" | "HEAD" }
  | { readonly kind: "stats" }
  | { readonly kind: "pair_options" }
  | { readonly kind: "pair_lookup"; readonly slot: string | undefined }
  | {
      readonly kind: "host";
      readonly hostId: string;
      readonly credit: boolean;
      readonly passOptIn: boolean;
      readonly batch: boolean;
      readonly proof: string | undefined;
      readonly traffic: TrafficClass | undefined;
    }
  | {
      readonly kind: "client";
      readonly hostId: string;
      readonly pairSlotRaw: string | undefined;
      readonly pairSlot: string | undefined;
      readonly credit: boolean;
      readonly proof: string | undefined;
      readonly traffic: TrafficClass | undefined;
    }
  | { readonly kind: "restore"; readonly hostId: string }
  | { readonly kind: "error"; readonly status: 400 | 405; readonly message: string };

export const PAIR_CORS_HEADERS: Readonly<Record<string, string>> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "content-type",
  "cache-control": "no-store",
};

export function jsonResponse(body: unknown, status = 200, extraHeaders?: Readonly<Record<string, string>>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

export function buildHealthPayload(version: string, passHealth: PassHealthFields): Record<string, unknown> {
  if (passHealth.passes === "on") {
    return {
      ok: true,
      version,
      passes: "on",
      kid: passHealth.kid,
      accepted: passHealth.accepted,
    };
  }
  return { ok: true, version, passes: passHealth.passes };
}

export function isWebSocketUpgrade(request: Request): boolean {
  return request.headers.get("upgrade")?.toLowerCase() === "websocket";
}

export function authorizeStatsRequest(
  request: Request,
  token: string | undefined,
): "not_configured" | "unauthorized" | "ok" {
  if (token === undefined) return "not_configured";
  const auth = request.headers.get("authorization");
  if (auth === null || !auth.startsWith("Bearer ")) return "unauthorized";
  const presented = auth.slice("Bearer ".length);
  return timingSafeEqualText(presented, token) ? "ok" : "unauthorized";
}

export function matchRelayRoute(request: Request, url: URL): RelayRoute | undefined {
  const { pathname, searchParams } = url;
  const method = request.method.toUpperCase();

  if (pathname === "/healthz") {
    if (method === "GET" || method === "HEAD") return { kind: "healthz", method };
    return { kind: "error", status: 405, message: "method not allowed" };
  }

  if (pathname === "/stats/relay") {
    if (method === "GET") return { kind: "stats" };
    return { kind: "error", status: 405, message: "method not allowed" };
  }

  if (pathname.startsWith("/v1/pair/")) {
    if (method === "OPTIONS") return { kind: "pair_options" };
    if (method !== "GET") return { kind: "error", status: 405, message: "method not allowed" };
    const rawSlot = pathname.slice("/v1/pair/".length);
    const slot = PAIR_SLOT_PATTERN.test(rawSlot) ? rawSlot : undefined;
    return { kind: "pair_lookup", slot };
  }

  if (pathname.startsWith("/v1/host/")) {
    if (method !== "GET") return { kind: "error", status: 405, message: "method not allowed" };
    const hostId = pathname.slice("/v1/host/".length);
    if (!HOST_ID_PATTERN.test(hostId)) return { kind: "error", status: 400, message: "invalid hostId" };
    const proofParam = searchParams.get(PROOF_QUERY);
    return {
      kind: "host",
      hostId,
      credit: searchParams.get("credit") === "1",
      passOptIn: searchParams.get("pass") === "1",
      batch: searchParams.get("batch") === "1",
      proof: proofParam !== null && proofParam.length > 0 ? proofParam : undefined,
      traffic: parseTrafficClass(searchParams.get(TRAFFIC_QUERY)),
    };
  }

  if (pathname.startsWith("/v1/client/")) {
    if (method !== "GET") return { kind: "error", status: 405, message: "method not allowed" };
    const hostId = pathname.slice("/v1/client/".length);
    if (!HOST_ID_PATTERN.test(hostId)) return { kind: "error", status: 400, message: "invalid hostId" };
    const rawPair = searchParams.get("pair") ?? undefined;
    const pairSlot = rawPair !== undefined && PAIR_SLOT_PATTERN.test(rawPair) ? rawPair : undefined;
    const proofParam = searchParams.get(PROOF_QUERY);
    return {
      kind: "client",
      hostId,
      pairSlotRaw: rawPair,
      pairSlot,
      credit: searchParams.get("credit") === "1",
      proof: proofParam !== null && proofParam.length > 0 ? proofParam : undefined,
      traffic: parseTrafficClass(searchParams.get(TRAFFIC_QUERY)),
    };
  }

  if (pathname.startsWith("/v1/restore/")) {
    if (method !== "GET") return { kind: "error", status: 405, message: "method not allowed" };
    const hostId = pathname.slice("/v1/restore/".length);
    if (!HOST_ID_PATTERN.test(hostId)) return { kind: "error", status: 400, message: "invalid hostId" };
    return { kind: "restore", hostId };
  }

  return undefined;
}
