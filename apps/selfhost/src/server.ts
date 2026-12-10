import { createMcpGateway, type McpGateway } from "@doriface/mcp-gateway";
import { createBridge } from "../../push-bridge/src/bridge.ts";
import type { SelfhostConfig } from "./config.ts";
import { createDistributionService, type DistributionService, isInstallerClient } from "./distribution.ts";
import { jsonResponse, methodNotAllowed, textResponse } from "./http-utils.ts";
import type { RelaySocketData, StandaloneRelay } from "./relay-contract.ts";
import { createStaticHandler, STORAGE_MARK_PATH } from "./static.ts";
import { createTelemetryCollector, type TelemetryCollector } from "./telemetry.ts";

export interface SelfhostServerOptions {
  readonly config: SelfhostConfig;
  readonly relay?: StandaloneRelay | undefined;
  readonly now?: (() => number) | undefined;
  readonly log?: ((line: string) => void) | undefined;
}

export interface RunningSelfhostServer {
  readonly server: Bun.Server<RelaySocketData>;
  readonly url: string;
  readonly telemetry: TelemetryCollector;
  readonly distribution: DistributionService;
  readonly mcpGateway: McpGateway | undefined;
  close(): void;
}

function isRelayPath(pathname: string): boolean {
  return (
    pathname.startsWith("/v1/host/") ||
    pathname.startsWith("/v1/client/") ||
    pathname.startsWith("/v1/pair/") ||
    pathname.startsWith("/v1/restore/") ||
    pathname === "/stats/relay"
  );
}

function isPushBridgePath(pathname: string): boolean {
  return (
    pathname.startsWith("/v1/apns/") || pathname.startsWith("/v1/apns-sandbox/") || pathname.startsWith("/v1/fcm/")
  );
}

function stripReservedHealthKeys(payload: Record<string, unknown>): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (key === "ok" || key === "service") continue;
    extra[key] = value;
  }
  return extra;
}

function healthResponse(method: string, payload: Record<string, unknown>, status = 200): Response {
  if (method !== "GET" && method !== "HEAD") return methodNotAllowed("GET, HEAD");
  return new Response(method === "HEAD" ? null : JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

export function startSelfhostServer(options: SelfhostServerOptions): RunningSelfhostServer {
  const { config, relay } = options;
  const telemetry = createTelemetryCollector({
    dbPath: config.telemetryDbPath,
    statsToken: config.statsToken,
    now: options.now,
  });
  const distribution = createDistributionService({
    releasesDir: config.releasesDir,
    downloadsDbPath: config.downloadsDbPath,
    origin: config.origin,
    now: options.now,
  });
  const staticHandler = createStaticHandler({
    webDir: config.webDir,
    landingDir: config.landingDir,
    origin: config.origin,
  });
  const pushHandler =
    config.pushBridge === undefined
      ? undefined
      : createBridge(config.pushBridge, {
          now: options.now,
          log: options.log,
        });

  const onlineHostSockets = new Map<string, Set<string>>();
  const checkOnlineHost =
    relay === undefined ? undefined : (hostId: string): boolean => (onlineHostSockets.get(hostId)?.size ?? 0) > 0;

  const websocket: Bun.WebSocketHandler<RelaySocketData> =
    relay === undefined
      ? { message(): void {} }
      : {
          ...relay.websocket,
          open(ws): void {
            if (ws.data.kind === "host") {
              let ids = onlineHostSockets.get(ws.data.hostId);
              if (ids === undefined) {
                ids = new Set();
                onlineHostSockets.set(ws.data.hostId, ids);
              }
              ids.add(ws.data.id);
            }
            relay.websocket.open?.(ws);
          },
          close(ws, code, reason): void {
            if (ws.data.kind === "host") {
              const ids = onlineHostSockets.get(ws.data.hostId);
              ids?.delete(ws.data.id);
              if (ids !== undefined && ids.size === 0) onlineHostSockets.delete(ws.data.hostId);
            }
            relay.websocket.close?.(ws, code, reason);
          },
        };

  let mcpGateway: McpGateway | undefined;

  const server = Bun.serve<RelaySocketData>({
    hostname: config.host,
    port: config.port,
    // Bun's default 10s HTTP idleTimeout resets large binary downloads behind Cloudflare Proxy (#56).
    idleTimeout: 255,
    websocket,
    async fetch(request, bunServer): Promise<Response | undefined> {
      const { pathname } = new URL(request.url);

      if (pathname === "/healthz") {
        const extra = relay === undefined ? {} : stripReservedHealthKeys(relay.healthPayload());
        return healthResponse(request.method, { ok: true, service: "doriface-web", ...extra });
      }
      if (pathname === "/healthz/relay") {
        if (relay === undefined) {
          return healthResponse(request.method, { ok: false, service: "doriface-relay", error: "not mounted" }, 503);
        }
        return healthResponse(request.method, { ok: true, service: "doriface-relay", ...relay.healthPayload() });
      }
      if (pathname === "/healthz/telemetry") {
        return healthResponse(request.method, { ok: true, service: "doriface-telemetry" });
      }
      if (pathname === "/healthz/get") {
        return healthResponse(request.method, { ok: true, service: "doriface-get" });
      }
      if (pathname === "/healthz/mcp") {
        return healthResponse(request.method, { ok: true, enabled: mcpGateway !== undefined });
      }

      if (pathname === STORAGE_MARK_PATH) {
        return staticHandler.handleStorageMark(request);
      }

      const telemetryResponse = await telemetry.handleFetch(request);
      if (telemetryResponse !== undefined) return telemetryResponse;

      if (isPushBridgePath(pathname)) {
        if (pushHandler === undefined) return jsonResponse({ error: "push bridge not configured" }, 503);
        return pushHandler(request);
      }

      if (isRelayPath(pathname)) {
        if (relay === undefined) {
          return pathname === "/stats/relay"
            ? textResponse(404, "not found")
            : jsonResponse({ error: "relay not mounted" }, 503);
        }
        const relayResponse = await relay.handleFetch(request, bunServer);
        if (relayResponse instanceof Response) return relayResponse;
        if (request.headers.get("upgrade")?.toLowerCase() === "websocket") return undefined;
        return textResponse(404, "not found");
      }

      if (pathname.startsWith("/v1/")) {
        return textResponse(404, "not found");
      }

      if (mcpGateway !== undefined) {
        const mcpResponse = await mcpGateway.handleFetch(request);
        if (mcpResponse !== undefined) return mcpResponse;
      }

      if (pathname === "/oauth/authorize" || pathname === "/oauth/authorize/") {
        return staticHandler.handleWeb(request, { "Cross-Origin-Opener-Policy": "unsafe-none" });
      }

      if (
        pathname.startsWith("/.well-known/") ||
        pathname === "/mcp" ||
        pathname.startsWith("/mcp/") ||
        pathname.startsWith("/oauth/")
      ) {
        return jsonResponse({ error: "not found" }, 404);
      }

      if (pathname === "/") {
        if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET, HEAD");
        const vary = { Vary: "User-Agent, Accept" };
        if (isInstallerClient(request)) {
          return distribution.serveInstaller(request, "stable", vary);
        }
        return staticHandler.handleWeb(request, vary);
      }

      const distResponse = await distribution.handleFetch(request);
      if (distResponse !== undefined) return distResponse;

      const landingResponse = staticHandler.handleLanding(request);
      if (landingResponse !== undefined) return landingResponse;

      return staticHandler.handleWeb(request);
    },
  });

  const url = `http://${server.hostname === "0.0.0.0" ? "127.0.0.1" : server.hostname}:${server.port}`;

  if (config.mcpGateway !== undefined) {
    const localRelayUrl =
      config.port === 0 && config.mcpGateway.localRelayUrl === "http://127.0.0.1:0"
        ? `http://127.0.0.1:${server.port}`
        : config.mcpGateway.localRelayUrl;
    mcpGateway = createMcpGateway(
      {
        ...config.mcpGateway,
        localRelayUrl,
        ...(checkOnlineHost === undefined ? {} : { checkOnlineHost }),
      },
      { now: options.now },
    );
  }

  return {
    server,
    url,
    telemetry,
    distribution,
    mcpGateway,
    close(): void {
      server.stop(true);
      mcpGateway?.close();
      relay?.close();
      telemetry.close();
      distribution.close();
      onlineHostSockets.clear();
    },
  };
}

export const createSelfhostServer = startSelfhostServer;
