import { randomId, sha256Hex } from "./envelope.ts";
import {
  CORS_PUBLIC_HEADERS,
  corsPreflightResponse,
  isRecord,
  jsonResponse,
  methodNotAllowed,
  oauthErrorResponse,
  readJsonBody,
} from "./http.ts";
import type { McpStore, TokenAuthMethod } from "./store.ts";

const MAX_REGISTER_BYTES = 32 * 1024;
const MAX_REDIRECT_URIS = 20;
const CUSTOM_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:$/iu;
const BLOCKED_SCHEMES: ReadonlySet<string> = new Set([
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "blob:",
  "about:",
  "ws:",
  "wss:",
  "ftp:",
  "mailto:",
  "tel:",
  "chrome:",
  "edge:",
]);
const ALLOWED_AUTH_METHODS: ReadonlySet<string> = new Set(["none", "client_secret_post", "client_secret_basic"]);
const ALLOWED_GRANT_TYPES: ReadonlySet<string> = new Set(["authorization_code", "refresh_token"]);
const ALLOWED_RESPONSE_TYPES: ReadonlySet<string> = new Set(["code"]);

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/u.test(part))) return false;
  const nums = parts.map(Number);
  const [a = -1, b = -1] = nums;
  if (nums.some((n) => n < 0 || n > 255)) return false;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateIpv6(hostname: string): boolean {
  const bare = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  if (!bare.includes(":")) return false;
  const lower = bare.toLowerCase();
  return (
    lower === "::1" || lower === "::" || lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd")
  );
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "[::1]" || lower === "::1";
}

export function validateRedirectUri(raw: string, gatewayOrigin: string): string | undefined {
  if (raw.length === 0 || raw.length > 2048) return "redirect_uri must be a non-empty URI";
  if (raw.includes("#")) return "redirect_uri must not contain a fragment";
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return "redirect_uri is not a valid URL";
  }
  const protocol = parsed.protocol.toLowerCase();
  if (BLOCKED_SCHEMES.has(protocol)) return `redirect_uri scheme ${protocol} is not allowed`;

  if (protocol === "https:") {
    if (parsed.hostname === "") return "https redirect_uri requires a hostname";
    if (parsed.username !== "" || parsed.password !== "") return "redirect_uri must not carry credentials";
    if (parsed.origin === gatewayOrigin) return "redirect_uri must not point to this authorization server";
    if (isPrivateIpv4(parsed.hostname) || isPrivateIpv6(parsed.hostname)) {
      return "https redirect_uri must not target a private IP";
    }
    return undefined;
  }

  if (protocol === "http:") {
    if (parsed.username !== "" || parsed.password !== "") return "redirect_uri must not carry credentials";
    if (!isLoopbackHost(parsed.hostname)) {
      return "plain http redirect_uri is only allowed on loopback (127.0.0.1, localhost, [::1])";
    }
    return undefined;
  }

  if (!CUSTOM_SCHEME_PATTERN.test(protocol)) return "redirect_uri has an unsupported scheme";
  return undefined;
}

export function normalizeResource(
  raw: string | null | undefined,
  origin: string,
):
  | {
      readonly ok: true;
      readonly resource: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    } {
  const defaultResource = `${origin}/mcp`;
  if (raw === undefined || raw === null || raw.trim() === "") {
    return { ok: true, resource: defaultResource };
  }
  const normalized = raw.trim().replace(/\/+$/, "");
  if (normalized === defaultResource || normalized === origin) {
    return { ok: true, resource: defaultResource };
  }
  return { ok: false, error: `resource must target ${defaultResource}` };
}

function defaultClientName(redirectUris: readonly string[]): string {
  const first = redirectUris[0];
  if (first === undefined) return "MCP Client";
  try {
    const parsed = new URL(first);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.hostname || "MCP Client";
    }
    return parsed.protocol.replace(/:$/, "") || "MCP Client";
  } catch {
    return "MCP Client";
  }
}

export async function handleRegister(
  request: Request,
  store: McpStore,
  origin: string,
  now: () => number,
): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflightResponse();
  if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS", CORS_PUBLIC_HEADERS);

  const parsed = await readJsonBody(request, MAX_REGISTER_BYTES);
  if (!parsed.ok) return parsed.response;
  if (!isRecord(parsed.value)) {
    return oauthErrorResponse("invalid_client_metadata", "registration body must be a JSON object");
  }
  const body = parsed.value;

  const rawRedirectUris = body["redirect_uris"];
  if (!Array.isArray(rawRedirectUris) || rawRedirectUris.length === 0 || rawRedirectUris.length > MAX_REDIRECT_URIS) {
    return oauthErrorResponse("invalid_redirect_uri", "redirect_uris must be a non-empty array");
  }
  const redirectUris: string[] = [];
  for (const item of rawRedirectUris) {
    if (typeof item !== "string") {
      return oauthErrorResponse("invalid_redirect_uri", "every redirect_uri must be a string");
    }
    const err = validateRedirectUri(item, origin);
    if (err !== undefined) return oauthErrorResponse("invalid_redirect_uri", err);
    redirectUris.push(item);
  }

  const rawAuthMethod = body["token_endpoint_auth_method"] ?? "client_secret_basic";
  if (typeof rawAuthMethod !== "string" || !ALLOWED_AUTH_METHODS.has(rawAuthMethod)) {
    return oauthErrorResponse("invalid_client_metadata", "unsupported token_endpoint_auth_method");
  }
  const authMethod = rawAuthMethod as TokenAuthMethod;

  const rawGrantTypes = body["grant_types"] ?? ["authorization_code", "refresh_token"];
  if (
    !Array.isArray(rawGrantTypes) ||
    rawGrantTypes.length === 0 ||
    rawGrantTypes.some((item) => typeof item !== "string" || !ALLOWED_GRANT_TYPES.has(item))
  ) {
    return oauthErrorResponse("invalid_client_metadata", "unsupported grant_types");
  }
  const grantTypes = rawGrantTypes as string[];

  const rawResponseTypes = body["response_types"] ?? ["code"];
  if (
    !Array.isArray(rawResponseTypes) ||
    rawResponseTypes.length === 0 ||
    rawResponseTypes.some((item) => typeof item !== "string" || !ALLOWED_RESPONSE_TYPES.has(item))
  ) {
    return oauthErrorResponse("invalid_client_metadata", "unsupported response_types");
  }
  const responseTypes = rawResponseTypes as string[];

  const rawClientName = typeof body["client_name"] === "string" ? body["client_name"].trim() : "";
  const clientName = (rawClientName === "" ? defaultClientName(redirectUris) : rawClientName).slice(0, 120);
  const scope = typeof body["scope"] === "string" && body["scope"].trim() !== "" ? body["scope"].trim() : "mcp";

  const clientId = `dori_cli_${randomId(16)}`;
  const issuedAtMs = now();
  const issuedAtSec = Math.floor(issuedAtMs / 1000);
  const clientSecret = authMethod === "none" ? undefined : `dori_cs_${randomId(32)}`;

  store.insertClient({
    client_id: clientId,
    client_secret_hash: clientSecret === undefined ? null : sha256Hex(clientSecret),
    client_name: clientName,
    redirect_uris_json: JSON.stringify(redirectUris),
    token_endpoint_auth_method: authMethod,
    scope,
    created_at: new Date(issuedAtMs).toISOString(),
  });

  const responseBody: Record<string, unknown> = {
    client_id: clientId,
    client_id_issued_at: issuedAtSec,
    client_name: clientName,
    redirect_uris: redirectUris,
    grant_types: grantTypes,
    response_types: responseTypes,
    token_endpoint_auth_method: authMethod,
    scope,
  };
  if (clientSecret !== undefined) {
    responseBody["client_secret"] = clientSecret;
    responseBody["client_secret_expires_at"] = 0;
  }

  return jsonResponse(responseBody, 201, CORS_PUBLIC_HEADERS);
}
