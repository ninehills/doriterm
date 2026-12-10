import { checkName } from "@doriface/mesh";
import {
  HcRpcError,
  isJsonObject,
  type JsonValue,
  MESH_APPROVAL_DOC,
  MESH_OFFER_DOC,
  MESH_STATUS_DOC,
  type MeshPendingJoin,
  parseMeshStatus,
  parseSoloJoins,
  SOLO_JOINS_DOC,
} from "@doriface/protocol";
import { t } from "@doriface/ui";
import { answeredIn, type HostOutcome } from "../mesh/mesh-reader.ts";
import { meshNameOf } from "../mesh/member-name.ts";
import { APPROVE_MS, type DocCalls, type OwnJoin } from "../mesh/this-computer.ts";
import { normalizeCode } from "../pair/code.ts";
import { parsePairingFragment } from "../pair/fragment.ts";
import { inviteIn } from "../pair/invite-text.ts";
import { askOnce, OFFER_ANSWER_MS, offerFor } from "../workspace/join-command.ts";
import type { FetchLike } from "./mcp-devices.ts";

export const PERMISSION_SUMMARY =
  "Full cluster terminal, command, and file access across your machines. No device or mesh administration.";

export const DEVICE_NAME_HINT = "Lowercase letters, digits, dots, underscores, and hyphens (1-32 characters).";

export const DEFAULT_POLL_INTERVAL_MS = 800;
const POLL_TIMEOUT_MS = 300_000;
const APPROVAL_ATTEMPTS = 5;

export interface OAuthAuthorizeInfo {
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUri: string;
  readonly suggestedDeviceName: string;
  readonly state: string;
  readonly scope: string;
  readonly resource: string;
  readonly pinnedMeshId: string | null;
}

export type OAuthInfoResult =
  | { readonly ok: true; readonly info: OAuthAuthorizeInfo }
  | { readonly ok: false; readonly error: string };

export type OAuthInviteInput =
  | { readonly kind: "link"; readonly link: string }
  | { readonly kind: "code"; readonly code: string };

export interface OAuthDialRequest {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: "S256";
  readonly state: string;
  readonly scope: string;
  readonly resource: string;
  readonly deviceName: string;
  readonly invite: OAuthInviteInput;
  readonly autoConfirm?: boolean;
}

export interface OAuthDialResponse {
  readonly sessionId: string;
  readonly deviceName: string;
  readonly inviter: string;
  readonly meshId: string;
  readonly nonce: string;
  readonly code: string;
  readonly hostId: string;
  readonly fingerprint: string;
  readonly needsConfirm: boolean;
}

export type OAuthStatusState = "pending" | "approved" | "denied" | "expired" | "error";

export interface OAuthStatusResponse {
  readonly status: OAuthStatusState;
  readonly redirectUrl?: string | undefined;
  readonly error?: string | undefined;
  readonly deviceId?: string | undefined;
}

export interface OAuthDenyRequest {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state: string;
  readonly sessionId?: string | undefined;
}

export interface OAuthApi {
  info(search: string, signal?: AbortSignal): Promise<OAuthInfoResult>;
  dial(body: OAuthDialRequest, signal?: AbortSignal): Promise<OAuthDialResponse>;
  confirm(sessionId: string, signal?: AbortSignal): Promise<void>;
  status(sessionId: string, signal?: AbortSignal): Promise<OAuthStatusResponse>;
  deny(body: OAuthDenyRequest, signal?: AbortSignal): Promise<{ readonly redirectUrl: string }>;
}

export type ParsedOAuthInvite =
  | { readonly ok: true; readonly invite: OAuthInviteInput }
  | { readonly ok: false; readonly reason: string };

const INSTALL_COMMAND = /(?:^|\s)curl\s|DORIFACE_JOIN=|install\.sh/i;

/** Normalizes a suggested OAuth device name so it always satisfies `checkName`. */
export function initialDeviceName(suggested: string): string {
  const trimmed = suggested.trim();
  return checkName(trimmed) ? trimmed : meshNameOf(trimmed || "mcp-client");
}

/** Displays a safe summary host for the OAuth redirect target (e.g. `chatgpt.com`, `localhost:8787`, `cursor://`). */
export function redirectTargetLabel(redirectUri: string): string {
  try {
    const url = new URL(redirectUri);
    if (url.protocol === "https:" || url.protocol === "http:") return url.host;
    return `${url.protocol}//${url.host}`;
  } catch {
    return redirectUri;
  }
}

/** Validates a pasted mesh invite link or 8-character code locally before calling `/oauth/authorize/dial`. */
export function parseOAuthInvite(raw: string): ParsedOAuthInvite {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: false, reason: t("Paste a mesh invite link or enter an 8-character code.") };
  }
  if (INSTALL_COMMAND.test(trimmed)) {
    return {
      ok: false,
      reason: t(
        "This looks like a computer install command. Open Connect a device → Phone or browser and copy the invite link, or run doriface-host mesh pair.",
      ),
    };
  }
  const candidate = inviteIn(trimmed);
  if (candidate.includes("#")) {
    const parsed = parsePairingFragment(candidate);
    if (!parsed.ok) return { ok: false, reason: parsed.reason };
    if (parsed.offer.target !== "mesh") {
      return {
        ok: false,
        reason: t(
          "This is a single-machine pairing link (missing m=1). Open Connect a device → Phone or browser or run doriface-host mesh pair for a mesh invite.",
        ),
      };
    }
    return { ok: true, invite: { kind: "link", link: `doriface://pair${candidate}` } };
  }
  const code = normalizeCode(candidate);
  if (code === null) {
    return {
      ok: false,
      reason: t("Paste a mesh invite link or enter an 8-character code from doriface-host mesh pair."),
    };
  }
  return { ok: true, invite: { kind: "code", code } };
}

function errorMessageFrom(body: unknown, fallback: string): string {
  if (!isJsonObject(body)) return fallback;
  const desc = body["errorDescription"] ?? body["error_description"] ?? body["message"] ?? body["error"];
  return typeof desc === "string" && desc !== "" ? desc : fallback;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

/** Creates the HTTP client for `/oauth/authorize/*` against `baseUrl` (empty string for same-origin). */
export function createOAuthApi(baseUrl = "", fetcher: FetchLike = fetch): OAuthApi {
  return {
    async info(search, signal) {
      const query = search === "" ? "" : search.startsWith("?") ? search : `?${search}`;
      const response = await fetcher(`${baseUrl}/oauth/authorize/info${query}`, {
        headers: { accept: "application/json" },
        ...(signal === undefined ? {} : { signal }),
      });
      const body = await readJson(response);
      if (!response.ok || !isJsonObject(body) || body["ok"] !== true) {
        return {
          ok: false,
          error: errorMessageFrom(body, t("Invalid authorization request ({status}).", { status: response.status })),
        };
      }
      const clientId = asString(body["clientId"]);
      const clientName = asString(body["clientName"]);
      const redirectUri = asString(body["redirectUri"]);
      const suggestedDeviceName = asString(body["suggestedDeviceName"]);
      if (clientId === "" || clientName === "" || redirectUri === "") {
        return { ok: false, error: t("Authorization server returned an incomplete request summary.") };
      }
      const pinned = body["pinnedMeshId"];
      return {
        ok: true,
        info: {
          clientId,
          clientName,
          redirectUri,
          suggestedDeviceName,
          state: asString(body["state"]),
          scope: asString(body["scope"]),
          resource: asString(body["resource"]),
          pinnedMeshId: typeof pinned === "string" && pinned !== "" ? pinned : null,
        },
      };
    },

    async dial(payload, signal) {
      const response = await fetcher(`${baseUrl}/oauth/authorize/dial`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(payload),
        ...(signal === undefined ? {} : { signal }),
      });
      const body = await readJson(response);
      if (!response.ok || !isJsonObject(body)) {
        throw new Error(
          errorMessageFrom(body, t("Could not start device pairing ({status}).", { status: response.status })),
        );
      }
      const sessionId = asString(body["sessionId"]);
      const nonce = asString(body["nonce"]);
      const code = asString(body["code"]);
      const hostId = asString(body["hostId"]);
      const fingerprint = asString(body["fingerprint"]);
      if (sessionId === "" || nonce === "" || code === "" || hostId === "" || fingerprint === "") {
        throw new Error(t("Authorization server returned an incomplete join challenge."));
      }
      return {
        sessionId,
        deviceName: asString(body["deviceName"], payload.deviceName),
        inviter: asString(body["inviter"]),
        meshId: asString(body["meshId"]),
        nonce,
        code,
        hostId,
        fingerprint,
        needsConfirm: body["needsConfirm"] === true,
      };
    },

    async confirm(sessionId, signal) {
      const response = await fetcher(`${baseUrl}/oauth/authorize/confirm`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ sessionId }),
        ...(signal === undefined ? {} : { signal }),
      });
      if (!response.ok) {
        const body = await readJson(response);
        throw new Error(
          errorMessageFrom(body, t("Could not confirm join code ({status}).", { status: response.status })),
        );
      }
    },

    async status(sessionId, signal) {
      const response = await fetcher(`${baseUrl}/oauth/authorize/status?sessionId=${encodeURIComponent(sessionId)}`, {
        headers: { accept: "application/json" },
        ...(signal === undefined ? {} : { signal }),
      });
      const body = await readJson(response);
      if (!response.ok || !isJsonObject(body)) {
        throw new Error(
          errorMessageFrom(body, t("Could not read authorization status ({status}).", { status: response.status })),
        );
      }
      const status = body["status"];
      if (
        status !== "pending" &&
        status !== "approved" &&
        status !== "denied" &&
        status !== "expired" &&
        status !== "error"
      ) {
        throw new Error(t("Authorization server returned an unknown session status."));
      }
      const redirectUrl = typeof body["redirectUrl"] === "string" ? body["redirectUrl"] : undefined;
      const error = typeof body["error"] === "string" ? body["error"] : undefined;
      const deviceId = typeof body["deviceId"] === "string" ? body["deviceId"] : undefined;
      return { status, redirectUrl, error, deviceId };
    },

    async deny(payload, signal) {
      const response = await fetcher(`${baseUrl}/oauth/authorize/deny`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(payload),
        ...(signal === undefined ? {} : { signal }),
      });
      const body = await readJson(response);
      if (!response.ok || !isJsonObject(body) || typeof body["redirectUrl"] !== "string") {
        throw new Error(
          errorMessageFrom(body, t("Could not deny authorization ({status}).", { status: response.status })),
        );
      }
      return { redirectUrl: body["redirectUrl"] };
    },
  };
}

function abortError(): Error {
  return new DOMException("The operation was aborted.", "AbortError");
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    void (async () => {
      try {
        const value = await promise;
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      } catch (error) {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    })();
  });
}

/** Polls `/oauth/authorize/status` until the session settles or `signal` aborts. */
export async function pollAuthorizeStatus(
  api: Pick<OAuthApi, "status">,
  sessionId: string,
  options: { readonly signal: AbortSignal; readonly intervalMs?: number; readonly maxWaitMs?: number },
): Promise<OAuthStatusResponse> {
  const { signal, intervalMs = DEFAULT_POLL_INTERVAL_MS, maxWaitMs = POLL_TIMEOUT_MS } = options;
  const deadline = Date.now() + maxWaitMs;
  const step = async (): Promise<OAuthStatusResponse> => {
    if (signal.aborted) throw abortError();
    const result = await api.status(sessionId, signal);
    if (result.status !== "pending") return result;
    if (Date.now() >= deadline) return { status: "expired", error: t("Authorization timed out. Try again.") };
    await waitAbortable(intervalMs, signal);
    return step();
  };
  return step();
}

const pendingIn = (status: JsonValue, solo: JsonValue): readonly MeshPendingJoin[] =>
  parseMeshStatus(status)?.pending ?? parseSoloJoins(solo)?.pending ?? [];

/** Matches the gateway's exact pending join by all four attributes: nonce, hostId, fingerprint, and code. */
export const matchesPendingJoin = (held: MeshPendingJoin, target: OwnJoin): boolean =>
  held.kind === "client" &&
  held.nonce === target.nonce &&
  held.hostId === target.hostId &&
  held.fingerprint === target.fingerprint &&
  held.code === target.code;

const approvalOutcomeFor = (value: JsonValue, target: OwnJoin): HostOutcome | undefined => {
  const answered = answeredIn(value);
  return answered?.nonce === target.nonce && answered.verdict === "approve" ? answered.outcome : undefined;
};

async function writeApprovalOnce(calls: DocCalls, target: OwnJoin, signal: AbortSignal, attempt = 1): Promise<void> {
  if (signal.aborted) throw abortError();
  const approval = await calls.get(MESH_APPROVAL_DOC);
  const before = approvalOutcomeFor(approval.value, target);
  if (before !== undefined && before.kind !== "sent") {
    throw new Error(before.kind === "refused" ? before.reason : t("This join request already ended."));
  }
  if (before !== undefined) return;
  try {
    await calls.set(MESH_APPROVAL_DOC, { approve: target.nonce, code: target.code }, approval.version);
  } catch (error) {
    if (attempt >= APPROVAL_ATTEMPTS || !(error instanceof HcRpcError && error.kind === "conflict")) throw error;
    await writeApprovalOnce(calls, target, signal, attempt + 1);
  }
}

export type ConnectedApprovalStage = "offer" | "dial" | "approve" | "finishing";

export interface ConnectedApprovalParams {
  readonly info: OAuthAuthorizeInfo;
  readonly codeChallenge: string;
  readonly deviceName: string;
  readonly signal: AbortSignal;
  readonly pollIntervalMs?: number | undefined;
  readonly onStage?: ((stage: ConnectedApprovalStage) => void) | undefined;
}

/**
 * Path B one-click approval over an already paired E2EE host connection:
 * opens a single-use client invite via `doriface-mesh-offer`, dials the gateway with `autoConfirm: true`,
 * verifies the strict 4-tuple pending join on `doriface-mesh`, writes `doriface-mesh-approve`,
 * and polls `/oauth/authorize/status` until settled.
 */
export async function approveViaConnectedHost(
  calls: DocCalls,
  api: Pick<OAuthApi, "dial" | "confirm" | "status">,
  params: ConnectedApprovalParams,
): Promise<OAuthStatusResponse> {
  const { info, codeChallenge, deviceName, signal, pollIntervalMs, onStage } = params;
  onStage?.("offer");
  const request = crypto.randomUUID();
  const answered = calls.until(
    [MESH_OFFER_DOC],
    async () => offerFor((await calls.get(MESH_OFFER_DOC)).value, request),
    OFFER_ANSWER_MS,
    t("This host did not open a mesh invite. Update doriface-host or paste an invite manually."),
  );
  answered.catch(() => undefined);
  await askOnce(
    {
      get: () => calls.get(MESH_OFFER_DOC),
      set: (value, version) => calls.set(MESH_OFFER_DOC, value, version),
    },
    { request, client: true },
    () => signal.aborted,
  );
  const offer = await withAbort(answered, signal);
  if (offer.phase === "failed") throw new Error(offer.reason);
  if (offer.phase !== "ready") throw new Error(t("The mesh invite ended before authorization could finish."));

  onStage?.("dial");
  const dial = await api.dial(
    {
      clientId: info.clientId,
      redirectUri: info.redirectUri,
      codeChallenge,
      codeChallengeMethod: "S256",
      state: info.state,
      scope: info.scope,
      resource: info.resource,
      deviceName,
      invite: { kind: "link", link: offer.link },
      autoConfirm: true,
    },
    signal,
  );
  if (dial.needsConfirm) await api.confirm(dial.sessionId, signal);

  onStage?.("approve");
  const target: OwnJoin = {
    nonce: dial.nonce,
    hostId: dial.hostId,
    fingerprint: dial.fingerprint,
    code: dial.code,
  };
  await withAbort(
    calls.until(
      [MESH_STATUS_DOC, SOLO_JOINS_DOC],
      async () => {
        const [status, solo] = await Promise.all([calls.get(MESH_STATUS_DOC), calls.get(SOLO_JOINS_DOC)]);
        return pendingIn(status.value, solo.value).find((held) => matchesPendingJoin(held, target));
      },
      APPROVE_MS,
      t("The host did not show this authorization join request in time."),
    ),
    signal,
  );
  await writeApprovalOnce(calls, target, signal);
  const outcome = await withAbort(
    calls.until(
      [MESH_APPROVAL_DOC],
      async () => {
        const after = approvalOutcomeFor((await calls.get(MESH_APPROVAL_DOC)).value, target);
        return after === undefined || after.kind === "sent" ? undefined : after;
      },
      APPROVE_MS,
      t("The host did not confirm the mesh approval in time."),
    ),
    signal,
  );
  if (outcome.kind !== "taken") {
    throw new Error(
      outcome.kind === "refused" ? outcome.reason : t("The join request expired before the host approved it."),
    );
  }

  onStage?.("finishing");
  return pollAuthorizeStatus(api, dial.sessionId, {
    signal,
    ...(pollIntervalMs === undefined ? {} : { intervalMs: pollIntervalMs }),
  });
}
