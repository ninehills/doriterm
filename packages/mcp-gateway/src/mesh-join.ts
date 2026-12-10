import {
  base64urlDecode,
  base64urlEncode,
  checkName,
  closeCodeOf,
  concatBytes,
  fingerprintOf,
  generateEd25519,
  generateX25519,
  hostIdOf,
  idShaped,
  normalizePairingCode,
  PAIRING_TTL_MS,
  pairingSlotOf,
  parsePairingLink,
  rawStaticKey,
  relayWebSocketUrl,
  secureLink,
  type KeyPair,
  type PairingSecret,
} from "@doriface/crypto";
import { hashOf, memberCardOf, parseRecord, signCard, viewOf, type Signed } from "@doriface/mesh";
import {
  cardBodyFor,
  checkWelcome,
  JOIN_DEADLINE_MS,
  JOINER_EXPECTS,
  JoinRefused,
  meshInviteOf,
  MeshLines,
  runJoinCeremony,
  type Offer,
} from "@doriface/mesh/join";
import { CloseCode, connectRelayClient, lookupPairSlot, PairLookupError, relayOriginOf } from "@doriface/relay-client";
import { sha256 } from "@noble/hashes/sha2.js";

export type InviteInput =
  | { readonly kind: "link"; readonly link: string }
  | { readonly kind: "code"; readonly code: string };

export interface ResolvedInvite {
  readonly hostId: string;
  readonly noiseStaticPub: Uint8Array;
  readonly signPub: Uint8Array;
  readonly secret:
    | { readonly mode: "link"; readonly linkSecret: Uint8Array }
    | { readonly mode: "code"; readonly code: string };
  readonly relayUrl: string;
}

export interface MeshMachine {
  readonly hostId: string;
  readonly name: string;
  readonly noisePub: string;
  readonly signPub: string;
}

export interface DialedJoinReady {
  readonly inviter: string;
  readonly meshId: string;
  readonly nonce: string;
  readonly code: string;
  readonly hostId: string;
  readonly fingerprint: string;
  readonly needsConfirm: boolean;
}

export interface CompletedJoin {
  readonly meshId: string;
  readonly relayUrl: string;
  readonly hostId: string;
  readonly sign: KeyPair;
  readonly noise: KeyPair;
  readonly records: readonly Signed[];
  readonly machines: readonly MeshMachine[];
}

export interface ActiveJoinHandle {
  readonly ready: DialedJoinReady;
  readonly completion: Promise<CompletedJoin>;
  confirm(): void;
  abort(): void;
}

export class JoinInputError extends Error {
  override readonly name = "JoinInputError";
}

const FALLBACK_DEVICE_NAME = "mcp-client";
const ROSTER_LEAVE_TIMEOUT_MS = 3_000;
const UTF8 = new TextEncoder();

export function suggestDeviceName(clientName: string): string {
  const base = clientName
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[^a-z0-9]+$/, "");
  if (base === "") return FALLBACK_DEVICE_NAME;
  const candidate = base.endsWith("-mcp") ? base.slice(0, 32) : `${base.slice(0, 28)}-mcp`;
  const trimmed = candidate.replace(/[^a-z0-9]+$/, "");
  if (trimmed === "" || idShaped(trimmed) || !checkName(trimmed)) return FALLBACK_DEVICE_NAME;
  return trimmed;
}

export function normalizeDeviceName(raw: string, fallback: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return fallback;
  if (checkName(trimmed) && !idShaped(trimmed)) return trimmed;
  const slug = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 32)
    .replace(/[^a-z0-9]+$/, "");
  if (slug === "" || idShaped(slug) || !checkName(slug)) {
    throw new JoinInputError("Device name must use 1-32 lowercase letters, digits, dots, underscores, or hyphens.");
  }
  return slug;
}

export function resolveDialRelayUrl(relayUrl: string, configuredOrigin: string, localRelayUrl: string): string {
  const targetWs = relayWebSocketUrl(relayUrl);
  const originWs = relayWebSocketUrl(configuredOrigin);
  if (relayOriginOf(targetWs) === relayOriginOf(originWs)) {
    return relayWebSocketUrl(localRelayUrl);
  }
  return targetWs;
}

export function clientIdOf(signPub: Uint8Array): string {
  const digest = sha256(concatBytes(UTF8.encode("doriface-client/1"), signPub)).subarray(0, 16);
  let out = "";
  for (const byte of digest) out += byte.toString(16).padStart(2, "0");
  return out;
}

export function signClientCard(sign: KeyPair, noisePub: Uint8Array, name: string, offer: Offer): Signed {
  const body = cardBodyFor(
    { hostId: hostIdOf(sign.publicKey), sign, noisePub },
    { name, hcId: clientIdOf(sign.publicKey), devicePub: base64urlEncode(noisePub) },
    { mesh: offer.mesh, inviter: offer.inviter, nonce: offer.nonce, kind: "client" },
  );
  return signCard(body, sign.secretKey);
}

export function extractMeshMachines(records: readonly Signed[]): readonly MeshMachine[] {
  if (records.length === 0) return [];
  const view = viewOf(records);
  const byHash = new Map(records.map((record) => [hashOf(record), record]));
  const machines: MeshMachine[] = [];
  for (const signPub of view.members) {
    const record = byHash.get(view.governing.get(signPub) ?? "");
    const body = record === undefined ? undefined : parseRecord(record);
    const card = body === undefined ? undefined : memberCardOf(body);
    if (card === undefined || card.kind === "client") continue;
    machines.push({
      hostId: card.hostId,
      name: view.name.get(signPub) ?? card.name,
      noisePub: view.noise.get(signPub) ?? card.noisePub,
      signPub,
    });
  }
  return machines;
}

function cleanInviteLink(raw: string): string {
  const trimmed = raw.trim().replace(/^<|>$/g, "");
  const match = /(?:https?:\/\/|doriface:\/\/)\S+/u.exec(trimmed);
  return match?.[0] ?? trimmed;
}

export async function resolveInvite(
  invite: InviteInput,
  options: { readonly origin: string; readonly localRelayUrl: string; readonly now: () => number },
): Promise<ResolvedInvite> {
  if (invite.kind === "link") {
    const cleaned = cleanInviteLink(invite.link);
    let parsed: ReturnType<typeof parsePairingLink>;
    try {
      parsed = parsePairingLink(cleaned);
    } catch (error) {
      throw new JoinInputError(error instanceof Error ? error.message : "Invalid invite link");
    }
    try {
      meshInviteOf({ kind: "link", mesh: parsed.mesh === true });
    } catch (error) {
      throw new JoinInputError(error instanceof Error ? error.message : "Invite link is not a mesh invite");
    }
    return {
      hostId: parsed.hostId,
      noiseStaticPub: parsed.noiseStaticPub,
      signPub: parsed.signPub,
      secret: { mode: "link", linkSecret: parsed.linkSecret },
      relayUrl: parsed.relayUrl,
    };
  }

  let code: string;
  try {
    code = normalizePairingCode(invite.code);
  } catch (error) {
    throw new JoinInputError(error instanceof Error ? error.message : "Invalid 8-character pairing code");
  }
  let record: Awaited<ReturnType<typeof lookupPairSlot>>;
  try {
    record = await lookupPairSlot({
      relayUrl: options.localRelayUrl,
      code,
      now: options.now,
    });
  } catch (error) {
    if (error instanceof PairLookupError) throw new JoinInputError(error.message);
    throw new JoinInputError("Unable to look up pairing code on relay");
  }
  if (record === undefined) {
    throw new JoinInputError("No host is inviting with this code. It may have expired.");
  }
  return {
    hostId: record.hostId,
    noiseStaticPub: record.noiseStaticPub,
    signPub: record.signPub,
    secret: { mode: "code", code },
    relayUrl: relayWebSocketUrl(options.origin),
  };
}

function mapDialError(mode: "link" | "code", error: unknown): JoinInputError {
  const code = error instanceof Error ? closeCodeOf(error) : undefined;
  if (code === CloseCode.HostOffline) {
    return new JoinInputError("The inviting host is not connected to the relay.");
  }
  if (code === CloseCode.UnknownDevice || code === CloseCode.MeshCodeRefused) {
    return new JoinInputError("The host refused this invite: it was already used or expired.");
  }
  if (code === CloseCode.CryptoFailure) {
    return new JoinInputError(
      mode === "code" ? "The pairing code does not match this host." : "This invite does not match the host it names.",
    );
  }
  if (code === CloseCode.PairSlotUnknown) {
    return new JoinInputError("No host is inviting with this code. It may have expired.");
  }
  if (code === CloseCode.RateLimited) {
    return new JoinInputError("Too many pairing attempts. Try again later.");
  }
  if (error instanceof JoinRefused || error instanceof JoinInputError) {
    return new JoinInputError(error.message);
  }
  return new JoinInputError(error instanceof Error ? error.message : "Failed to dial inviting host");
}

export async function startMeshJoin(params: {
  readonly invite: InviteInput;
  readonly deviceName: string;
  readonly origin: string;
  readonly localRelayUrl: string;
  readonly pinnedMeshId: string | null;
  readonly autoConfirm: boolean;
  readonly now: () => number;
}): Promise<ActiveJoinHandle> {
  const resolved = await resolveInvite(params.invite, {
    origin: params.origin,
    localRelayUrl: params.localRelayUrl,
    now: params.now,
  });

  const sign = generateEd25519();
  const noise = generateX25519();
  const deviceHostId = hostIdOf(sign.publicKey);
  const deviceFingerprint = fingerprintOf(noise.publicKey);
  const dialRelayUrl = resolveDialRelayUrl(resolved.relayUrl, params.origin, params.localRelayUrl);

  const pairing: PairingSecret =
    resolved.secret.mode === "code"
      ? { mode: "code", code: resolved.secret.code, name: params.deviceName }
      : { mode: "link", linkSecret: resolved.secret.linkSecret, name: params.deviceName };

  const link = await connectRelayClient({
    relayUrl: dialRelayUrl,
    hostId: resolved.hostId,
    ...(resolved.secret.mode === "code" ? { pairSlot: pairingSlotOf(resolved.secret.code) } : {}),
    bestOf: 1,
  }).catch((error: unknown) => {
    throw mapDialError(resolved.secret.mode, error);
  });

  const secure = await secureLink(link, {
    role: "initiator",
    hostId: resolved.hostId,
    staticKey: rawStaticKey(noise),
    remoteStatic: resolved.noiseStaticPub,
    pairing,
    stream: "mesh",
  }).catch((error: unknown) => {
    link.close();
    throw mapDialError(resolved.secret.mode, error);
  });

  const lines = new MeshLines(secure, JOINER_EXPECTS);
  const readyDeferred = Promise.withResolvers<DialedJoinReady>();
  const confirmDeferred = Promise.withResolvers<boolean>();
  let settledReady = false;
  let capturedOffer: Offer | undefined;

  const ceremonyPromise = (async (): Promise<CompletedJoin> => {
    try {
      const welcome = await runJoinCeremony(lines, {
        kind: "client",
        handshakeHash: secure.handshakeHash,
        dialed: { hostId: resolved.hostId, noisePub: base64urlEncode(resolved.noiseStaticPub) },
        expiresAt: params.now() + Math.min(JOIN_DEADLINE_MS, PAIRING_TTL_MS),
        yes: false,
        card: async (offer) => {
          if (params.pinnedMeshId !== null && params.pinnedMeshId !== offer.mesh) {
            throw new JoinRefused("This invite belongs to a different mesh than the one pinned to this gateway.");
          }
          capturedOffer = offer;
          return signClientCard(sign, noise.publicKey, params.deviceName, offer);
        },
        saveAnchor: async () => undefined,
        clearAnchor: async () => undefined,
        confirm: async (code) => {
          const offer = capturedOffer;
          if (offer === undefined) throw new JoinRefused("missing mesh offer");
          const autoProceed =
            params.autoConfirm || (params.pinnedMeshId !== null && params.pinnedMeshId === offer.mesh);
          const ready: DialedJoinReady = {
            inviter: resolved.hostId,
            meshId: offer.mesh,
            nonce: offer.nonce,
            code,
            hostId: deviceHostId,
            fingerprint: deviceFingerprint,
            needsConfirm: !autoProceed,
          };
          settledReady = true;
          readyDeferred.resolve(ready);
          if (autoProceed) return true;
          return await confirmDeferred.promise;
        },
      });

      checkWelcome(welcome.records, welcome.offer, {
        identity: { sign, noisePub: noise.publicKey },
        kind: "client",
        dialed: { hostId: resolved.hostId, noisePub: resolved.noiseStaticPub },
      });

      const machines = extractMeshMachines(welcome.records);
      return {
        meshId: welcome.offer.mesh,
        relayUrl: resolved.relayUrl,
        hostId: deviceHostId,
        sign,
        noise,
        records: welcome.records,
        machines,
      };
    } catch (error) {
      if (!settledReady) {
        settledReady = true;
        readyDeferred.reject(mapDialError(resolved.secret.mode, error));
      }
      throw error;
    } finally {
      lines.close(1000, "join complete");
    }
  })();

  // Prevent unhandled rejection if caller fails before awaiting completion.
  ceremonyPromise.catch(() => undefined);

  const ready = await readyDeferred.promise;
  return {
    ready,
    completion: ceremonyPromise,
    confirm(): void {
      confirmDeferred.resolve(true);
    },
    abort(): void {
      confirmDeferred.resolve(false);
      lines.close(CloseCode.UnknownDevice, "aborted");
    },
  };
}

async function leaveOnHost(params: {
  readonly machine: MeshMachine;
  readonly dialUrl: string;
  readonly sign: KeyPair;
  readonly noise: KeyPair;
  readonly displayName: string;
  readonly signal: AbortSignal;
}): Promise<boolean> {
  const link = await connectRelayClient({
    relayUrl: params.dialUrl,
    hostId: params.machine.hostId,
    bestOf: 1,
    timeoutMs: ROSTER_LEAVE_TIMEOUT_MS,
    signal: params.signal,
  });
  const secure = await secureLink(link, {
    role: "initiator",
    hostId: params.machine.hostId,
    staticKey: rawStaticKey(params.noise),
    remoteStatic: base64urlDecode(params.machine.noisePub),
    stream: "roster",
    timeoutMs: ROSTER_LEAVE_TIMEOUT_MS,
  }).catch((error: unknown) => {
    link.close();
    throw error;
  });
  const lines = new MeshLines(secure, JOINER_EXPECTS);
  const waitDone = async (): Promise<boolean> => {
    const line = await lines.next();
    if (line.t === "records") return waitDone();
    return line.t === "done";
  };
  try {
    const offer = await lines.next();
    if (offer.t !== "offer") return false;
    const card = signClientCard(params.sign, params.noise.publicKey, params.displayName, offer);
    lines.expect("records", "done", "refused");
    lines.send({ t: "leave", card });
    return await waitDone();
  } finally {
    lines.close(1000, "leave complete");
  }
}

export async function bestEffortRosterLeave(params: {
  readonly machines: readonly MeshMachine[];
  readonly relayUrl: string;
  readonly origin: string;
  readonly localRelayUrl: string;
  readonly sign: KeyPair;
  readonly noise: KeyPair;
  readonly displayName: string;
  readonly checkOnlineHost?: ((hostId: string) => boolean) | undefined;
}): Promise<boolean> {
  const ordered = params.machines.toSorted((a, b) => {
    const aOnline = params.checkOnlineHost?.(a.hostId) === true ? 0 : 1;
    const bOnline = params.checkOnlineHost?.(b.hostId) === true ? 0 : 1;
    return aOnline - bOnline;
  });
  const dialUrl = resolveDialRelayUrl(params.relayUrl, params.origin, params.localRelayUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ROSTER_LEAVE_TIMEOUT_MS);
  const tryHost = async (index: number): Promise<boolean> => {
    const machine = ordered[index];
    if (machine === undefined) return false;
    try {
      if (
        await leaveOnHost({
          machine,
          dialUrl,
          sign: params.sign,
          noise: params.noise,
          displayName: params.displayName,
          signal: controller.signal,
        })
      ) {
        return true;
      }
    } catch {
      // Try next host in mesh.
    }
    return tryHost(index + 1);
  };
  try {
    return await tryHost(0);
  } finally {
    clearTimeout(timer);
  }
}
