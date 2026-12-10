import type { McpGatewayConfig } from "./config.ts";
import { parseToken, randomId, sha256Hex, timingSafeStringEqual, unwrapDeviceKeys } from "./envelope.ts";
import type { ActiveDeviceContext, HcPool } from "./hc-pool.ts";
import {
  CORS_PUBLIC_HEADERS,
  corsPreflightResponse,
  isRecord,
  jsonResponse,
  methodNotAllowed,
  readJsonBody,
  unauthorizedMcpResponse,
} from "./http.ts";
import {
  MCP_SERVER_INSTRUCTIONS,
  MCP_SKILL_MANUAL_MD,
  MCP_SKILL_PROMPTS,
  MCP_SKILL_PROMPT_NAME,
  MCP_SKILL_RESOURCES,
  MCP_SKILL_RESOURCE_URI,
} from "./mcp-guide.ts";
import { executeMcpTool, MCP_TOOL_DEFINITIONS } from "./mcp-tools.ts";
import type { McpStore } from "./store.ts";

const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"] as const;
const DEFAULT_PROTOCOL_VERSION = "2025-11-25";
const MAX_MCP_BODY_BYTES = 1024 * 1024;
const MAX_SSE_TOOL_TIMEOUT_SEC = 600;
const UTF8 = new TextEncoder();

interface McpSession {
  readonly sessionId: string;
  readonly deviceId: string;
  protocolVersion: string;
}

export interface McpTransport {
  handleFetch(request: Request): Promise<Response>;
  close(): void;
}

function extractBearerToken(header: string | null): string | undefined {
  if (header === null) return undefined;
  const match = /^Bearer\s+(\S+)$/iu.exec(header.trim());
  return match?.[1];
}

function rpcOk(id: string | number, result: unknown): Record<string, unknown> {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id: string | number | null, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function negotiateVersion(requested: unknown): string {
  if (typeof requested === "string" && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) {
    return requested;
  }
  return DEFAULT_PROTOCOL_VERSION;
}

function wipeContext(ctx: ActiveDeviceContext): void {
  ctx.material.signPriv.fill(0);
  ctx.material.noisePriv.fill(0);
}

export function createMcpTransport(
  config: McpGatewayConfig,
  store: McpStore,
  pool: HcPool,
  now: () => number,
): McpTransport {
  const sessions = new Map<string, McpSession>();
  const deletedSessions = new Set<string>();

  function authenticate(request: Request): ActiveDeviceContext | Response {
    const rawToken = extractBearerToken(request.headers.get("authorization"));
    if (rawToken === undefined) return unauthorizedMcpResponse(config.origin);
    const parsed = parseToken(rawToken, "access");
    if (parsed === undefined) return unauthorizedMcpResponse(config.origin);
    const grant = store.getGrantById(parsed.id);
    if (grant === null || !timingSafeStringEqual(sha256Hex(rawToken), grant.token_hash)) {
      return unauthorizedMcpResponse(config.origin);
    }
    if (grant.revoked_at !== null || now() >= grant.expires_at) {
      return unauthorizedMcpResponse(config.origin, "access token expired or revoked");
    }
    const device = store.getDevice(grant.device_id);
    if (device === null || device.revoked_at !== null) {
      return unauthorizedMcpResponse(config.origin, "device revoked");
    }
    const material = unwrapDeviceKeys(grant.key_envelope, parsed.secretBytes, grant.grant_id);
    if (material === undefined) {
      return unauthorizedMcpResponse(config.origin, "unable to unlock device credentials");
    }
    store.touchDeviceLastCall(device.device_id, new Date(now()).toISOString());
    return {
      device,
      material,
      machines: pool.parseMachines(device),
    };
  }

  function sessionHeaders(session: McpSession): Readonly<Record<string, string>> {
    return {
      ...CORS_PUBLIC_HEADERS,
      "Mcp-Session-Id": session.sessionId,
      "MCP-Protocol-Version": session.protocolVersion,
    };
  }

  function resolveSession(request: Request, deviceId: string, isInitialize: boolean): McpSession | "deleted" {
    const headerId = request.headers.get("mcp-session-id")?.trim();
    if (!isInitialize && headerId !== undefined && headerId !== "") {
      if (deletedSessions.has(headerId)) return "deleted";
      const existing = sessions.get(headerId);
      if (existing !== undefined && existing.deviceId === deviceId) return existing;
      const recreated: McpSession = {
        sessionId: headerId,
        deviceId,
        protocolVersion: negotiateVersion(request.headers.get("mcp-protocol-version")),
      };
      sessions.set(headerId, recreated);
      return recreated;
    }
    const sessionId = randomId(16);
    const created: McpSession = {
      sessionId,
      deviceId,
      protocolVersion: negotiateVersion(request.headers.get("mcp-protocol-version")),
    };
    sessions.set(sessionId, created);
    return created;
  }

  async function handlePost(request: Request, ctx: ActiveDeviceContext): Promise<Response> {
    const parsed = await readJsonBody(request, MAX_MCP_BODY_BYTES);
    if (!parsed.ok) {
      wipeContext(ctx);
      return new Response(parsed.response.body, {
        status: parsed.response.status,
        headers: { ...Object.fromEntries(parsed.response.headers.entries()), ...CORS_PUBLIC_HEADERS },
      });
    }
    if (!isRecord(parsed.value) || parsed.value["jsonrpc"] !== "2.0" || typeof parsed.value["method"] !== "string") {
      wipeContext(ctx);
      return jsonResponse(rpcError(null, -32600, "Invalid JSON-RPC 2.0 request"), 400, CORS_PUBLIC_HEADERS);
    }

    const msg = parsed.value;
    const method = msg["method"];
    const hasId = "id" in msg && msg["id"] !== undefined && msg["id"] !== null;
    const id = hasId && (typeof msg["id"] === "string" || typeof msg["id"] === "number") ? msg["id"] : null;

    const session = resolveSession(request, ctx.device.device_id, method === "initialize");
    if (session === "deleted") {
      wipeContext(ctx);
      return jsonResponse({ error: "session_not_found" }, 404, CORS_PUBLIC_HEADERS);
    }

    if (!hasId) {
      wipeContext(ctx);
      return new Response(null, { status: 202, headers: sessionHeaders(session) });
    }
    if (id === null) {
      wipeContext(ctx);
      return jsonResponse(
        rpcError(null, -32600, "JSON-RPC id must be a string or number"),
        400,
        sessionHeaders(session),
      );
    }

    if (method === "initialize") {
      const params = isRecord(msg["params"]) ? msg["params"] : {};
      session.protocolVersion = negotiateVersion(params["protocolVersion"]);
      wipeContext(ctx);
      return jsonResponse(
        rpcOk(id, {
          protocolVersion: session.protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          },
          instructions: MCP_SERVER_INSTRUCTIONS,
          serverInfo: {
            name: "doriface-mcp-gateway",
            title: "Doriterm",
            version: "0.1.0",
            websiteUrl: config.origin,
            icons: [
              { src: `${config.origin}/icon-192.png`, mimeType: "image/png", sizes: ["192x192"] },
              { src: `${config.origin}/icon-512.png`, mimeType: "image/png", sizes: ["512x512"] },
              { src: `${config.origin}/icon.svg`, mimeType: "image/svg+xml", sizes: ["any"] },
            ],
          },
        }),
        200,
        sessionHeaders(session),
      );
    }

    if (method === "ping") {
      wipeContext(ctx);
      return jsonResponse(rpcOk(id, {}), 200, sessionHeaders(session));
    }

    if (method === "resources/list") {
      wipeContext(ctx);
      return jsonResponse(rpcOk(id, { resources: MCP_SKILL_RESOURCES }), 200, sessionHeaders(session));
    }

    if (method === "resources/read") {
      const params = isRecord(msg["params"]) ? msg["params"] : {};
      const uri = typeof params["uri"] === "string" ? params["uri"] : "";
      wipeContext(ctx);
      if (uri !== MCP_SKILL_RESOURCE_URI) {
        return jsonResponse(rpcError(id, -32602, `Resource not found: ${uri}`), 200, sessionHeaders(session));
      }
      return jsonResponse(
        rpcOk(id, {
          contents: [{ uri: MCP_SKILL_RESOURCE_URI, mimeType: "text/markdown", text: MCP_SKILL_MANUAL_MD }],
        }),
        200,
        sessionHeaders(session),
      );
    }

    if (method === "prompts/list") {
      wipeContext(ctx);
      return jsonResponse(rpcOk(id, { prompts: MCP_SKILL_PROMPTS }), 200, sessionHeaders(session));
    }

    if (method === "prompts/get") {
      const params = isRecord(msg["params"]) ? msg["params"] : {};
      const name = typeof params["name"] === "string" ? params["name"] : "";
      wipeContext(ctx);
      if (name !== MCP_SKILL_PROMPT_NAME) {
        return jsonResponse(rpcError(id, -32602, `Prompt not found: ${name}`), 200, sessionHeaders(session));
      }
      return jsonResponse(
        rpcOk(id, {
          description: MCP_SKILL_PROMPTS[0]?.description ?? "Doriterm hc manual",
          messages: [{ role: "user", content: { type: "text", text: MCP_SKILL_MANUAL_MD } }],
        }),
        200,
        sessionHeaders(session),
      );
    }

    if (method === "tools/list") {
      wipeContext(ctx);
      return jsonResponse(rpcOk(id, { tools: MCP_TOOL_DEFINITIONS }), 200, sessionHeaders(session));
    }

    if (method === "tools/call") {
      const params = isRecord(msg["params"]) ? msg["params"] : {};
      const toolName = typeof params["name"] === "string" ? params["name"] : "";
      if (toolName === "") {
        wipeContext(ctx);
        return jsonResponse(rpcError(id, -32602, "missing tool name"), 200, sessionHeaders(session));
      }

      const accept = request.headers.get("accept")?.toLowerCase() ?? "";
      const wantsSse = accept.includes("text/event-stream");
      if (wantsSse) {
        return streamToolCall(request, id, toolName, params["arguments"], ctx, session);
      }

      const abort = new AbortController();
      const onRequestAbort = (): void => abort.abort();
      request.signal.addEventListener("abort", onRequestAbort, { once: true });
      try {
        const result = await executeMcpTool({
          name: toolName,
          args: params["arguments"],
          ctx,
          pool,
          store,
          config,
          maxTimeoutSec: config.jsonTimeoutCapSec,
          signal: abort.signal,
          now,
        });
        return jsonResponse(
          rpcOk(id, { content: [{ type: "text", text: result.text }], isError: result.isError }),
          200,
          sessionHeaders(session),
        );
      } finally {
        request.signal.removeEventListener("abort", onRequestAbort);
        wipeContext(ctx);
      }
    }

    wipeContext(ctx);
    return jsonResponse(rpcError(id, -32601, `Method not found: ${method}`), 200, sessionHeaders(session));
  }

  function streamToolCall(
    request: Request,
    id: string | number,
    toolName: string,
    args: unknown,
    ctx: ActiveDeviceContext,
    session: McpSession,
  ): Response {
    const abort = new AbortController();
    const onRequestAbort = (): void => abort.abort();
    request.signal.addEventListener("abort", onRequestAbort, { once: true });
    let keepalive: ReturnType<typeof setInterval> | undefined;
    let finished = false;

    const cleanup = (): void => {
      if (finished) return;
      finished = true;
      if (keepalive !== undefined) clearInterval(keepalive);
      request.signal.removeEventListener("abort", onRequestAbort);
      wipeContext(ctx);
    };

    const stream = new ReadableStream<Uint8Array>({
      start(controller): void {
        keepalive = setInterval(() => {
          if (finished) return;
          try {
            controller.enqueue(UTF8.encode(": keepalive\n\n"));
          } catch {
            abort.abort();
            cleanup();
          }
        }, config.sseKeepaliveMs);

        const run = async (): Promise<void> => {
          try {
            const result = await executeMcpTool({
              name: toolName,
              args,
              ctx,
              pool,
              store,
              config,
              maxTimeoutSec: MAX_SSE_TOOL_TIMEOUT_SEC,
              signal: abort.signal,
              now,
            });
            if (finished) return;
            const rpc = rpcOk(id, { content: [{ type: "text", text: result.text }], isError: result.isError });
            try {
              controller.enqueue(UTF8.encode(`event: message\ndata: ${JSON.stringify(rpc)}\n\n`));
              controller.close();
            } catch {
              // Stream already closed by client.
            }
          } catch (error) {
            if (finished) return;
            const rpc = rpcError(id, -32603, error instanceof Error ? error.message : String(error));
            try {
              controller.enqueue(UTF8.encode(`event: message\ndata: ${JSON.stringify(rpc)}\n\n`));
              controller.close();
            } catch {
              // Stream already closed by client.
            }
          } finally {
            cleanup();
          }
        };
        void run();
      },
      cancel(): void {
        abort.abort();
        cleanup();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        ...sessionHeaders(session),
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  }

  return {
    async handleFetch(request: Request): Promise<Response> {
      if (request.method === "OPTIONS") return corsPreflightResponse();

      const auth = authenticate(request);
      if (auth instanceof Response) return auth;

      if (request.method === "GET") {
        wipeContext(auth);
        return methodNotAllowed("POST, DELETE, OPTIONS", CORS_PUBLIC_HEADERS);
      }

      if (request.method === "DELETE") {
        const sessionId = request.headers.get("mcp-session-id")?.trim() ?? "";
        const existing = sessionId === "" ? undefined : sessions.get(sessionId);
        wipeContext(auth);
        if (existing === undefined || existing.deviceId !== auth.device.device_id) {
          return jsonResponse({ error: "session_not_found" }, 404, CORS_PUBLIC_HEADERS);
        }
        sessions.delete(sessionId);
        deletedSessions.add(sessionId);
        return new Response(null, { status: 204, headers: CORS_PUBLIC_HEADERS });
      }

      if (request.method === "POST") {
        return handlePost(request, auth);
      }

      wipeContext(auth);
      return methodNotAllowed("POST, DELETE, OPTIONS", CORS_PUBLIC_HEADERS);
    },
    close(): void {
      sessions.clear();
      deletedSessions.clear();
    },
  };
}
