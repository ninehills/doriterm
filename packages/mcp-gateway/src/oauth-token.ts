import { base64urlEncode } from "@doriface/crypto";
import type { McpGatewayConfig } from "./config.ts";
import {
  mintToken,
  parseToken,
  randomId,
  sha256Hex,
  timingSafeStringEqual,
  unwrapDeviceKeys,
  verifyPkceS256,
  wrapDeviceKeys,
} from "./envelope.ts";
import {
  CORS_PUBLIC_HEADERS,
  checkSameOrigin,
  corsPreflightResponse,
  isRecord,
  jsonResponse,
  methodNotAllowed,
  oauthErrorResponse,
  readBoundedText,
} from "./http.ts";
import type { AuthorizeController } from "./oauth-authorize.ts";
import { normalizeResource } from "./oauth-register.ts";
import type { McpStore, OAuthClientRow } from "./store.ts";

const MAX_TOKEN_BODY_BYTES = 32 * 1024;

export interface DeviceRevokeHook {
  revokeDeviceSession(deviceId: string): Promise<void>;
}

async function parseTokenBody(request: Request): Promise<Readonly<Record<string, string>> | Response> {
  const raw = await readBoundedText(request, MAX_TOKEN_BODY_BYTES);
  if (raw === "too_large") return oauthErrorResponse("invalid_request", "payload too large", 413);
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType.includes("application/json")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return oauthErrorResponse("invalid_request", "invalid JSON body");
    }
    if (!isRecord(parsed)) return oauthErrorResponse("invalid_request", "body must be an object");
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") out[key] = value;
    }
    return out;
  }
  const params = new URLSearchParams(raw);
  const out: Record<string, string> = {};
  for (const [key, value] of params.entries()) out[key] = value;
  return out;
}

function readBasicAuth(
  header: string | null,
): { readonly clientId: string; readonly clientSecret: string } | undefined {
  if (header === null || !header.startsWith("Basic ")) return undefined;
  let decoded: string;
  try {
    decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
  } catch {
    return undefined;
  }
  const colon = decoded.indexOf(":");
  if (colon <= 0) return undefined;
  return {
    clientId: decodeURIComponent(decoded.slice(0, colon)),
    clientSecret: decodeURIComponent(decoded.slice(colon + 1)),
  };
}

function authenticateClient(
  request: Request,
  body: Readonly<Record<string, string>>,
  store: McpStore,
): { readonly ok: true; readonly client: OAuthClientRow } | { readonly ok: false; readonly response: Response } {
  const basic = readBasicAuth(request.headers.get("authorization"));
  const clientId = basic?.clientId ?? body["client_id"] ?? "";
  const clientSecret = basic?.clientSecret ?? body["client_secret"];
  if (clientId === "") {
    return { ok: false, response: oauthErrorResponse("invalid_client", "missing client_id", 401) };
  }
  const client = store.getClient(clientId);
  if (client === null) {
    return { ok: false, response: oauthErrorResponse("invalid_client", "unknown client_id", 401) };
  }
  if (client.token_endpoint_auth_method !== "none") {
    if (
      clientSecret === undefined ||
      client.client_secret_hash === null ||
      !timingSafeStringEqual(sha256Hex(clientSecret), client.client_secret_hash)
    ) {
      return { ok: false, response: oauthErrorResponse("invalid_client", "invalid client credentials", 401) };
    }
  }
  return { ok: true, client };
}

export async function handleTokenEndpoint(
  request: Request,
  config: McpGatewayConfig,
  store: McpStore,
  authorize: AuthorizeController,
  now: () => number,
): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflightResponse();
  if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS", CORS_PUBLIC_HEADERS);

  const body = await parseTokenBody(request);
  if (body instanceof Response) return body;

  const auth = authenticateClient(request, body, store);
  if (!auth.ok) return auth.response;
  const { client } = auth;

  const grantType = body["grant_type"];
  if (grantType === "authorization_code") {
    return handleAuthCodeGrant(body, client, config, store, authorize, now);
  }
  if (grantType === "refresh_token") {
    return handleRefreshGrant(body, client, config, store, now);
  }
  return oauthErrorResponse("unsupported_grant_type", "grant_type must be authorization_code or refresh_token");
}

function handleAuthCodeGrant(
  body: Readonly<Record<string, string>>,
  client: OAuthClientRow,
  config: McpGatewayConfig,
  store: McpStore,
  authorize: AuthorizeController,
  now: () => number,
): Response {
  const code = body["code"] ?? "";
  const redirectUri = body["redirect_uri"] ?? "";
  const codeVerifier = body["code_verifier"] ?? "";
  if (code === "" || redirectUri === "" || codeVerifier === "") {
    return oauthErrorResponse("invalid_request", "code, redirect_uri, and code_verifier are required");
  }

  const pending = authorize.consumeAuthCode(code);
  if (pending === undefined) {
    return oauthErrorResponse("invalid_grant", "authorization code is invalid or expired");
  }
  if (pending.used) {
    if (pending.issuedGrantId !== undefined) {
      store.revokeDevice(pending.deviceId, new Date(now()).toISOString());
    }
    return oauthErrorResponse("invalid_grant", "authorization code has already been used");
  }
  if (pending.clientId !== client.client_id || pending.redirectUri !== redirectUri) {
    return oauthErrorResponse("invalid_grant", "authorization code does not match client or redirect_uri");
  }
  const resourceCheck = normalizeResource(body["resource"], config.origin);
  if (!resourceCheck.ok) {
    return oauthErrorResponse("invalid_target", resourceCheck.error);
  }
  if (resourceCheck.resource !== pending.resource) {
    return oauthErrorResponse("invalid_target", "resource mismatch");
  }
  if (!verifyPkceS256(codeVerifier, pending.codeChallenge)) {
    return oauthErrorResponse("invalid_grant", "invalid PKCE code_verifier");
  }

  const nowMs = now();
  const isoNow = new Date(nowMs).toISOString();
  const access = mintToken("access");
  const refresh = mintToken("refresh");
  const familyId = randomId(16);
  const material = { signPriv: pending.sign.secretKey, noisePriv: pending.noise.secretKey };
  const accessEnvelope = wrapDeviceKeys(material, access.secretBytes, access.id);
  const refreshEnvelope = wrapDeviceKeys(material, refresh.secretBytes, refresh.id);

  store.issueGrantTransaction({
    device: {
      device_id: pending.deviceId,
      display_name: pending.deviceName,
      client_id: client.client_id,
      client_name: client.client_name,
      mesh_id: pending.meshId,
      host_id: pending.hostId,
      sign_pub: base64urlEncode(pending.sign.publicKey),
      noise_pub: base64urlEncode(pending.noise.publicKey),
      relay_url: pending.relayUrl,
      records_json: JSON.stringify(pending.records),
      created_at: isoNow,
      last_call_at: null,
      revoked_at: null,
    },
    grant: {
      grant_id: access.id,
      device_id: pending.deviceId,
      client_id: client.client_id,
      token_hash: access.tokenHash,
      key_envelope: accessEnvelope,
      scope: pending.scope,
      resource: pending.resource,
      created_at: isoNow,
      expires_at: nowMs + config.accessTokenTtlSec * 1000,
      revoked_at: null,
    },
    refresh: {
      refresh_id: refresh.id,
      family_id: familyId,
      device_id: pending.deviceId,
      client_id: client.client_id,
      token_hash: refresh.tokenHash,
      key_envelope: refreshEnvelope,
      scope: pending.scope,
      resource: pending.resource,
      created_at: isoNow,
      expires_at: nowMs + config.refreshTokenTtlSec * 1000,
      used_at: null,
      revoked_at: null,
    },
  });

  authorize.markAuthCodeGrant(code, access.id);

  return jsonResponse(
    {
      access_token: access.token,
      token_type: "Bearer",
      expires_in: config.accessTokenTtlSec,
      refresh_token: refresh.token,
      scope: pending.scope,
    },
    200,
    CORS_PUBLIC_HEADERS,
  );
}

function handleRefreshGrant(
  body: Readonly<Record<string, string>>,
  client: OAuthClientRow,
  config: McpGatewayConfig,
  store: McpStore,
  now: () => number,
): Response {
  const rawToken = body["refresh_token"] ?? "";
  const parsed = parseToken(rawToken, "refresh");
  if (parsed === undefined) {
    return oauthErrorResponse("invalid_grant", "invalid refresh_token");
  }
  const row = store.getRefreshById(parsed.id);
  if (row === null || !timingSafeStringEqual(sha256Hex(rawToken), row.token_hash)) {
    return oauthErrorResponse("invalid_grant", "invalid refresh_token");
  }
  if (row.client_id !== client.client_id) {
    return oauthErrorResponse("invalid_grant", "refresh_token does not belong to this client");
  }
  const resourceCheck = normalizeResource(body["resource"], config.origin);
  if (!resourceCheck.ok) {
    return oauthErrorResponse("invalid_target", resourceCheck.error);
  }
  if (resourceCheck.resource !== row.resource) {
    return oauthErrorResponse("invalid_target", "resource mismatch");
  }

  const nowMs = now();
  const isoNow = new Date(nowMs).toISOString();
  if (row.used_at !== null || row.revoked_at !== null) {
    store.revokeFamily(row.family_id, row.device_id, isoNow);
    return oauthErrorResponse("invalid_grant", "refresh_token reuse detected; token family revoked");
  }
  if (nowMs >= row.expires_at) {
    return oauthErrorResponse("invalid_grant", "refresh_token expired");
  }
  const device = store.getDevice(row.device_id);
  if (device === null || device.revoked_at !== null) {
    return oauthErrorResponse("invalid_grant", "device has been revoked");
  }

  const material = unwrapDeviceKeys(row.key_envelope, parsed.secretBytes, parsed.id);
  if (material === undefined) {
    return oauthErrorResponse("invalid_grant", "unable to unlock device key envelope");
  }

  const nextAccess = mintToken("access");
  const nextRefresh = mintToken("refresh");
  const accessEnvelope = wrapDeviceKeys(material, nextAccess.secretBytes, nextAccess.id);
  const refreshEnvelope = wrapDeviceKeys(material, nextRefresh.secretBytes, nextRefresh.id);
  material.signPriv.fill(0);
  material.noisePriv.fill(0);

  store.rotateRefreshTransaction({
    oldRefreshId: row.refresh_id,
    usedAt: isoNow,
    newGrant: {
      grant_id: nextAccess.id,
      device_id: row.device_id,
      client_id: client.client_id,
      token_hash: nextAccess.tokenHash,
      key_envelope: accessEnvelope,
      scope: row.scope,
      resource: row.resource,
      created_at: isoNow,
      expires_at: nowMs + config.accessTokenTtlSec * 1000,
      revoked_at: null,
    },
    newRefresh: {
      refresh_id: nextRefresh.id,
      family_id: row.family_id,
      device_id: row.device_id,
      client_id: client.client_id,
      token_hash: nextRefresh.tokenHash,
      key_envelope: refreshEnvelope,
      scope: row.scope,
      resource: row.resource,
      created_at: isoNow,
      expires_at: nowMs + config.refreshTokenTtlSec * 1000,
      used_at: null,
      revoked_at: null,
    },
  });

  return jsonResponse(
    {
      access_token: nextAccess.token,
      token_type: "Bearer",
      expires_in: config.accessTokenTtlSec,
      refresh_token: nextRefresh.token,
      scope: row.scope,
    },
    200,
    CORS_PUBLIC_HEADERS,
  );
}

export async function handleRevokeEndpoint(request: Request, store: McpStore, now: () => number): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflightResponse();
  if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS", CORS_PUBLIC_HEADERS);

  const body = await parseTokenBody(request);
  if (body instanceof Response) return body;
  const rawToken = body["token"] ?? "";
  const isoNow = new Date(now()).toISOString();

  const parsedAccess = parseToken(rawToken, "access");
  if (parsedAccess !== undefined) {
    const grant = store.getGrantById(parsedAccess.id);
    if (grant !== null && timingSafeStringEqual(sha256Hex(rawToken), grant.token_hash)) {
      store.revokeGrant(grant.grant_id, isoNow);
    }
    return jsonResponse({}, 200, CORS_PUBLIC_HEADERS);
  }

  const parsedRefresh = parseToken(rawToken, "refresh");
  if (parsedRefresh !== undefined) {
    const refresh = store.getRefreshById(parsedRefresh.id);
    if (refresh !== null && timingSafeStringEqual(sha256Hex(rawToken), refresh.token_hash)) {
      store.revokeFamily(refresh.family_id, refresh.device_id, isoNow);
    }
  }
  return jsonResponse({}, 200, CORS_PUBLIC_HEADERS);
}

export function handleListDevices(request: Request, config: McpGatewayConfig, store: McpStore): Response {
  if (request.method !== "GET") return methodNotAllowed("GET");
  const sameOriginErr = checkSameOrigin(request, config.origin);
  if (sameOriginErr !== undefined) return sameOriginErr;
  const devices = store.listDevices().map((row) => ({
    deviceId: row.device_id,
    displayName: row.display_name,
    clientName: row.client_name,
    meshId: row.mesh_id,
    hostId: row.host_id,
    signPub: row.sign_pub,
    createdAt: row.created_at,
    lastCallAt: row.last_call_at,
    revokedAt: row.revoked_at,
  }));
  return jsonResponse({ devices });
}

export async function handleRevokeDevice(
  request: Request,
  deviceId: string,
  config: McpGatewayConfig,
  store: McpStore,
  hook: DeviceRevokeHook,
  now: () => number,
): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const sameOriginErr = checkSameOrigin(request, config.origin);
  if (sameOriginErr !== undefined) return sameOriginErr;

  const isoNow = new Date(now()).toISOString();
  const existed = store.revokeDevice(deviceId, isoNow);
  if (!existed) {
    return jsonResponse({ error: "not_found", errorDescription: "unknown deviceId" }, 404);
  }
  await hook.revokeDeviceSession(deviceId);
  return jsonResponse({ ok: true, deviceId, revokedAt: isoNow });
}
