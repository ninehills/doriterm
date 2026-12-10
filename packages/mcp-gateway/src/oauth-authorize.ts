import type { KeyPair } from "@doriface/crypto";
import type { Signed } from "@doriface/mesh";
import type { McpGatewayConfig } from "./config.ts";
import { randomId } from "./envelope.ts";
import { checkSameOrigin, isRecord, jsonResponse, methodNotAllowed, readJsonBody } from "./http.ts";
import {
  JoinInputError,
  normalizeDeviceName,
  startMeshJoin,
  suggestDeviceName,
  type ActiveJoinHandle,
  type InviteInput,
} from "./mesh-join.ts";
import { normalizeResource } from "./oauth-register.ts";
import type { McpStore, OAuthClientRow } from "./store.ts";

const MAX_AUTH_BODY_BYTES = 32 * 1024;
const SESSION_TTL_MS = 10 * 60 * 1000;
const PKCE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43,128}$/u;

export interface PendingAuthCode {
  readonly code: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly scope: string;
  readonly resource: string;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly meshId: string;
  readonly hostId: string;
  readonly relayUrl: string;
  readonly sign: KeyPair;
  readonly noise: KeyPair;
  readonly records: readonly Signed[];
  readonly expiresAt: number;
  used: boolean;
  issuedGrantId?: string | undefined;
}

interface JoinSession {
  readonly sessionId: string;
  readonly deviceId: string;
  readonly expiresAt: number;
  readonly handle: ActiveJoinHandle;
  status: "pending" | "approved" | "denied" | "expired" | "error";
  redirectUrl?: string | undefined;
  error?: string | undefined;
}

interface ValidatedAuthParams {
  readonly client: OAuthClientRow;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly state: string | null;
  readonly scope: string;
  readonly resource: string;
}

export interface AuthorizeController {
  handleFetch(request: Request, pathname: string): Promise<Response | undefined>;
  consumeAuthCode(code: string): PendingAuthCode | undefined;
  markAuthCodeGrant(code: string, grantId: string): void;
  close(): void;
}

function parseRedirectUris(rawJson: string): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function buildRedirectUrl(
  redirectUri: string,
  origin: string,
  params: Readonly<Record<string, string | null | undefined>>,
): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, value);
    }
  }
  url.searchParams.set("iss", origin);
  return url.toString();
}

function validateAuthParams(
  store: McpStore,
  origin: string,
  input: {
    readonly clientId: string | null;
    readonly redirectUri: string | null;
    readonly responseType: string | null;
    readonly codeChallenge: string | null;
    readonly codeChallengeMethod: string | null;
    readonly state: string | null;
    readonly scope: string | null;
    readonly resource: string | null;
  },
):
  | { readonly ok: true; readonly value: ValidatedAuthParams }
  | { readonly ok: false; readonly error: string; readonly errorDescription: string } {
  if (input.clientId === null || input.clientId === "") {
    return { ok: false, error: "invalid_request", errorDescription: "missing client_id" };
  }
  const client = store.getClient(input.clientId);
  if (client === null) {
    return { ok: false, error: "invalid_client", errorDescription: "unknown client_id" };
  }
  if (input.redirectUri === null || input.redirectUri === "") {
    return { ok: false, error: "invalid_request", errorDescription: "missing redirect_uri" };
  }
  const registeredUris = parseRedirectUris(client.redirect_uris_json);
  if (!registeredUris.includes(input.redirectUri)) {
    return { ok: false, error: "invalid_request", errorDescription: "redirect_uri is not registered for this client" };
  }
  if (input.responseType !== "code") {
    return { ok: false, error: "unsupported_response_type", errorDescription: "response_type must be code" };
  }
  if (input.codeChallengeMethod !== "S256") {
    return { ok: false, error: "invalid_request", errorDescription: "code_challenge_method must be S256" };
  }
  if (input.codeChallenge === null || !PKCE_CHALLENGE_PATTERN.test(input.codeChallenge)) {
    return { ok: false, error: "invalid_request", errorDescription: "missing or invalid code_challenge" };
  }
  const resourceCheck = normalizeResource(input.resource, origin);
  if (!resourceCheck.ok) {
    return { ok: false, error: "invalid_target", errorDescription: resourceCheck.error };
  }
  const scope = input.scope !== null && input.scope.trim() !== "" ? input.scope.trim() : client.scope || "mcp";
  return {
    ok: true,
    value: {
      client,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      state: input.state,
      scope,
      resource: resourceCheck.resource,
    },
  };
}

function classifyFailureStatus(error: unknown): {
  readonly status: "denied" | "expired" | "error";
  readonly message: string;
} {
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();
  if (lower.includes("denied") || lower.includes("not joined") || lower.includes("aborted")) {
    return { status: "denied", message };
  }
  if (lower.includes("expired") || lower.includes("ask for a new invite")) {
    return { status: "expired", message };
  }
  return { status: "error", message };
}

function parseInviteInput(raw: unknown): InviteInput | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw["kind"] === "link" && typeof raw["link"] === "string") {
    return { kind: "link", link: raw["link"] };
  }
  if (raw["kind"] === "code" && typeof raw["code"] === "string") {
    return { kind: "code", code: raw["code"] };
  }
  return undefined;
}

export function createAuthorizeController(
  config: McpGatewayConfig,
  store: McpStore,
  now: () => number,
): AuthorizeController {
  const sessions = new Map<string, JoinSession>();
  const authCodes = new Map<string, PendingAuthCode>();

  function sweepExpired(): void {
    const current = now();
    for (const [id, session] of sessions) {
      if (current >= session.expiresAt) {
        if (session.status === "pending") {
          session.status = "expired";
          session.handle.abort();
        }
        if (current >= session.expiresAt + 60_000) sessions.delete(id);
      }
    }
    for (const [code, entry] of authCodes) {
      if (current >= entry.expiresAt + 60_000) {
        entry.sign.secretKey.fill(0);
        entry.noise.secretKey.fill(0);
        authCodes.delete(code);
      }
    }
  }

  function handleInfo(request: Request): Response {
    if (request.method !== "GET") return methodNotAllowed("GET");
    const sameOriginErr = checkSameOrigin(request, config.origin);
    if (sameOriginErr !== undefined) return sameOriginErr;
    const url = new URL(request.url);
    const verdict = validateAuthParams(store, config.origin, {
      clientId: url.searchParams.get("client_id"),
      redirectUri: url.searchParams.get("redirect_uri"),
      responseType: url.searchParams.get("response_type"),
      codeChallenge: url.searchParams.get("code_challenge"),
      codeChallengeMethod: url.searchParams.get("code_challenge_method"),
      state: url.searchParams.get("state"),
      scope: url.searchParams.get("scope"),
      resource: url.searchParams.get("resource"),
    });
    if (!verdict.ok) {
      return jsonResponse({ ok: false, error: verdict.error, errorDescription: verdict.errorDescription }, 400);
    }
    const { client, redirectUri, state, scope, resource } = verdict.value;
    return jsonResponse({
      ok: true,
      clientId: client.client_id,
      clientName: client.client_name,
      redirectUri,
      suggestedDeviceName: suggestDeviceName(client.client_name),
      state: state ?? "",
      scope,
      resource,
      pinnedMeshId: store.getPinnedMeshId(),
    });
  }

  async function handleDial(request: Request): Promise<Response> {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const sameOriginErr = checkSameOrigin(request, config.origin);
    if (sameOriginErr !== undefined) return sameOriginErr;
    sweepExpired();

    const parsed = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    if (!parsed.ok) return parsed.response;
    if (!isRecord(parsed.value)) {
      return jsonResponse({ error: "invalid_request", errorDescription: "body must be a JSON object" }, 400);
    }
    const body = parsed.value;
    const str = (key: string): string | null => (typeof body[key] === "string" ? body[key] : null);

    const verdict = validateAuthParams(store, config.origin, {
      clientId: str("clientId"),
      redirectUri: str("redirectUri"),
      responseType: "code",
      codeChallenge: str("codeChallenge"),
      codeChallengeMethod: str("codeChallengeMethod"),
      state: str("state"),
      scope: str("scope"),
      resource: str("resource"),
    });
    if (!verdict.ok) {
      return jsonResponse({ error: verdict.error, errorDescription: verdict.errorDescription }, 400);
    }

    const invite = parseInviteInput(body["invite"]);
    if (invite === undefined) {
      return jsonResponse({ error: "invalid_request", errorDescription: "missing invite" }, 400);
    }

    let deviceName: string;
    try {
      deviceName = normalizeDeviceName(str("deviceName") ?? "", suggestDeviceName(verdict.value.client.client_name));
    } catch (error) {
      return jsonResponse(
        { error: "invalid_request", errorDescription: error instanceof Error ? error.message : "invalid device name" },
        400,
      );
    }

    let handle: ActiveJoinHandle;
    try {
      handle = await startMeshJoin({
        invite,
        deviceName,
        origin: config.origin,
        localRelayUrl: config.localRelayUrl,
        pinnedMeshId: store.getPinnedMeshId(),
        autoConfirm: body["autoConfirm"] === true,
        now,
      });
    } catch (error) {
      const message =
        error instanceof JoinInputError ? error.message : error instanceof Error ? error.message : "dial failed";
      return jsonResponse({ error: "dial_failed", errorDescription: message }, 400);
    }

    const sessionId = randomId(16);
    const deviceId = randomId(16);
    const session: JoinSession = {
      sessionId,
      deviceId,
      expiresAt: now() + SESSION_TTL_MS,
      handle,
      status: "pending",
    };
    sessions.set(sessionId, session);

    const trackCompletion = async (): Promise<void> => {
      try {
        const completed = await handle.completion;
        if (session.status !== "pending") {
          completed.sign.secretKey.fill(0);
          completed.noise.secretKey.fill(0);
          return;
        }
        const code = randomId(32);
        authCodes.set(code, {
          code,
          clientId: verdict.value.client.client_id,
          clientName: verdict.value.client.client_name,
          redirectUri: verdict.value.redirectUri,
          codeChallenge: verdict.value.codeChallenge,
          scope: verdict.value.scope,
          resource: verdict.value.resource,
          deviceId,
          deviceName,
          meshId: completed.meshId,
          hostId: completed.hostId,
          relayUrl: completed.relayUrl,
          sign: completed.sign,
          noise: completed.noise,
          records: completed.records,
          expiresAt: now() + config.authCodeTtlSec * 1000,
          used: false,
        });
        session.status = "approved";
        session.redirectUrl = buildRedirectUrl(verdict.value.redirectUri, config.origin, {
          code,
          state: verdict.value.state,
        });
      } catch (error) {
        if (session.status !== "pending") return;
        const classified = classifyFailureStatus(error);
        session.status = classified.status;
        session.error = classified.message;
      }
    };
    void trackCompletion();

    return jsonResponse({
      sessionId,
      deviceName,
      inviter: handle.ready.inviter,
      meshId: handle.ready.meshId,
      nonce: handle.ready.nonce,
      code: handle.ready.code,
      hostId: handle.ready.hostId,
      fingerprint: handle.ready.fingerprint,
      needsConfirm: handle.ready.needsConfirm,
    });
  }

  async function handleConfirm(request: Request): Promise<Response> {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const sameOriginErr = checkSameOrigin(request, config.origin);
    if (sameOriginErr !== undefined) return sameOriginErr;
    const parsed = await readJsonBody(request, 8 * 1024);
    if (!parsed.ok) return parsed.response;
    if (!isRecord(parsed.value) || typeof parsed.value["sessionId"] !== "string") {
      return jsonResponse({ error: "invalid_request", errorDescription: "missing sessionId" }, 400);
    }
    const session = sessions.get(parsed.value["sessionId"]);
    if (session === undefined) {
      return jsonResponse({ error: "not_found", errorDescription: "unknown sessionId" }, 404);
    }
    if (session.status !== "pending") {
      return jsonResponse({ error: "invalid_state", errorDescription: `session is ${session.status}` }, 409);
    }
    session.handle.confirm();
    return jsonResponse({ ok: true });
  }

  function handleStatus(request: Request): Response {
    if (request.method !== "GET") return methodNotAllowed("GET");
    const sameOriginErr = checkSameOrigin(request, config.origin);
    if (sameOriginErr !== undefined) return sameOriginErr;
    sweepExpired();
    const sessionId = new URL(request.url).searchParams.get("sessionId") ?? "";
    const session = sessions.get(sessionId);
    if (session === undefined) {
      return jsonResponse({ status: "expired", error: "session not found or expired" });
    }
    if (session.status === "approved") {
      return jsonResponse({
        status: "approved",
        redirectUrl: session.redirectUrl,
        deviceId: session.deviceId,
      });
    }
    return jsonResponse({
      status: session.status,
      ...(session.error === undefined ? {} : { error: session.error }),
    });
  }

  async function handleDeny(request: Request): Promise<Response> {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const sameOriginErr = checkSameOrigin(request, config.origin);
    if (sameOriginErr !== undefined) return sameOriginErr;
    const parsed = await readJsonBody(request, 8 * 1024);
    if (!parsed.ok) return parsed.response;
    if (!isRecord(parsed.value)) {
      return jsonResponse({ error: "invalid_request", errorDescription: "body must be a JSON object" }, 400);
    }
    const clientId = typeof parsed.value["clientId"] === "string" ? parsed.value["clientId"] : "";
    const redirectUri = typeof parsed.value["redirectUri"] === "string" ? parsed.value["redirectUri"] : "";
    const state = typeof parsed.value["state"] === "string" ? parsed.value["state"] : null;
    const sessionId = typeof parsed.value["sessionId"] === "string" ? parsed.value["sessionId"] : undefined;

    const client = store.getClient(clientId);
    if (client === null || !parseRedirectUris(client.redirect_uris_json).includes(redirectUri)) {
      return jsonResponse({ error: "invalid_request", errorDescription: "invalid clientId or redirectUri" }, 400);
    }

    if (sessionId !== undefined) {
      const session = sessions.get(sessionId);
      if (session !== undefined && session.status === "pending") {
        session.status = "denied";
        session.handle.abort();
      }
    }

    const redirectUrl = buildRedirectUrl(redirectUri, config.origin, {
      error: "access_denied",
      error_description: "The user denied the authorization request.",
      state,
    });
    return jsonResponse({ redirectUrl });
  }

  return {
    async handleFetch(request: Request, pathname: string): Promise<Response | undefined> {
      if (pathname === "/oauth/authorize/info") return handleInfo(request);
      if (pathname === "/oauth/authorize/dial") return handleDial(request);
      if (pathname === "/oauth/authorize/confirm") return handleConfirm(request);
      if (pathname === "/oauth/authorize/status") return handleStatus(request);
      if (pathname === "/oauth/authorize/deny") return handleDeny(request);
      return undefined;
    },
    consumeAuthCode(code: string): PendingAuthCode | undefined {
      sweepExpired();
      const entry = authCodes.get(code);
      if (entry === undefined) return undefined;
      if (now() >= entry.expiresAt) {
        entry.sign.secretKey.fill(0);
        entry.noise.secretKey.fill(0);
        authCodes.delete(code);
        return undefined;
      }
      return entry;
    },
    markAuthCodeGrant(code: string, grantId: string): void {
      const entry = authCodes.get(code);
      if (entry !== undefined) {
        entry.used = true;
        entry.issuedGrantId = grantId;
        entry.sign.secretKey.fill(0);
        entry.noise.secretKey.fill(0);
      }
    },
    close(): void {
      for (const session of sessions.values()) {
        if (session.status === "pending") session.handle.abort();
      }
      sessions.clear();
      for (const entry of authCodes.values()) {
        entry.sign.secretKey.fill(0);
        entry.noise.secretKey.fill(0);
      }
      authCodes.clear();
    },
  };
}
