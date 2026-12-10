import { HcConnection, HcConnectionClosedError, type CallOptions } from "@doriface/client";
import {
  base64urlDecode,
  ed25519FromSecret,
  rawStaticKey,
  secureLink,
  x25519FromSecret,
  type KeyPair,
} from "@doriface/crypto";
import type { Signed } from "@doriface/mesh";
import type { HcMethod, HcParams, HcResult } from "@doriface/protocol";
import { connectRelayClient } from "@doriface/relay-client";
import type { McpGatewayConfig } from "./config.ts";
import type { WrappedKeyMaterial } from "./envelope.ts";
import { bestEffortRosterLeave, extractMeshMachines, resolveDialRelayUrl, type MeshMachine } from "./mesh-join.ts";
import type { DeviceRevokeHook } from "./oauth-token.ts";
import type { McpDeviceRow } from "./store.ts";

const IDLE_EVICT_MS = 5 * 60 * 1000;
const DIAL_TIMEOUT_MS = 10_000;

export interface ActiveDeviceContext {
  readonly device: McpDeviceRow;
  readonly material: WrappedKeyMaterial;
  readonly machines: readonly MeshMachine[];
}

interface PooledEntry {
  readonly deviceId: string;
  readonly hostId: string;
  readonly hostName: string;
  readonly connection: HcConnection;
  readonly closeLink: () => void;
  timer: ReturnType<typeof setTimeout>;
}

interface LiveIdentity {
  readonly sign: KeyPair;
  readonly noise: KeyPair;
  readonly relayUrl: string;
  readonly displayName: string;
  readonly machines: readonly MeshMachine[];
}

export interface HcCallOutcome<M extends HcMethod> {
  readonly targetHostId: string;
  readonly targetHostName: string;
  readonly result: HcResult<M>;
}

export interface HcPool extends DeviceRevokeHook {
  call<M extends HcMethod>(
    ctx: ActiveDeviceContext,
    method: M,
    params: HcParams<M>,
    options?: {
      readonly machine?: string | undefined;
      readonly signal?: AbortSignal | undefined;
      readonly timeoutMs?: number | undefined;
    },
  ): Promise<HcCallOutcome<M>>;
  callOnHost<M extends HcMethod>(
    ctx: ActiveDeviceContext,
    machine: MeshMachine,
    method: M,
    params: HcParams<M>,
    options?: CallOptions,
  ): Promise<HcResult<M>>;
  parseMachines(device: McpDeviceRow): readonly MeshMachine[];
  close(): void;
}

function parseRecords(rawJson: string): readonly Signed[] {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    return Array.isArray(parsed) ? (parsed as Signed[]) : [];
  } catch {
    return [];
  }
}

const entryKey = (deviceId: string, hostId: string): string => `${deviceId}:${hostId}`;

function findMeshMachine(machines: readonly MeshMachine[], query: string): MeshMachine | undefined {
  const trimmed = query.trim();
  if (trimmed === "") return undefined;
  const lower = trimmed.toLowerCase();
  return machines.find((m) => m.hostId === trimmed || m.name.toLowerCase() === lower);
}

export function createHcPool(config: McpGatewayConfig): HcPool {
  const entries = new Map<string, PooledEntry>();
  const opening = new Map<string, Promise<PooledEntry>>();
  const liveIdentities = new Map<string, LiveIdentity>();

  function forgetIdentityIfUnused(deviceId: string): void {
    for (const entry of entries.values()) {
      if (entry.deviceId === deviceId) return;
    }
    const live = liveIdentities.get(deviceId);
    if (live !== undefined) {
      live.sign.secretKey.fill(0);
      live.noise.secretKey.fill(0);
      liveIdentities.delete(deviceId);
    }
  }

  function evictEntry(key: string): void {
    const entry = entries.get(key);
    if (entry === undefined) return;
    clearTimeout(entry.timer);
    entries.delete(key);
    entry.connection.close();
    entry.closeLink();
    forgetIdentityIfUnused(entry.deviceId);
  }

  function touchEntry(key: string, entry: PooledEntry): void {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => evictEntry(key), IDLE_EVICT_MS);
  }

  function rememberLiveIdentity(ctx: ActiveDeviceContext): void {
    if (liveIdentities.has(ctx.device.device_id)) return;
    liveIdentities.set(ctx.device.device_id, {
      sign: ed25519FromSecret(ctx.material.signPriv.slice()),
      noise: x25519FromSecret(ctx.material.noisePriv.slice()),
      relayUrl: ctx.device.relay_url,
      displayName: ctx.device.display_name,
      machines: ctx.machines,
    });
  }

  async function openHost(ctx: ActiveDeviceContext, machine: MeshMachine, signal?: AbortSignal): Promise<PooledEntry> {
    const key = entryKey(ctx.device.device_id, machine.hostId);
    const existing = entries.get(key);
    if (existing !== undefined && !existing.connection.closed) {
      touchEntry(key, existing);
      return existing;
    }
    const inFlight = opening.get(key);
    if (inFlight !== undefined) return inFlight;

    const promise = (async (): Promise<PooledEntry> => {
      const noise = x25519FromSecret(ctx.material.noisePriv);
      const dialUrl = resolveDialRelayUrl(ctx.device.relay_url, config.origin, config.localRelayUrl);
      const link = await connectRelayClient({
        relayUrl: dialUrl,
        hostId: machine.hostId,
        bestOf: 1,
        timeoutMs: DIAL_TIMEOUT_MS,
        signal,
      });
      const secure = await secureLink(link, {
        role: "initiator",
        hostId: machine.hostId,
        staticKey: rawStaticKey(noise),
        remoteStatic: base64urlDecode(machine.noisePub),
        stream: "hc",
        timeoutMs: DIAL_TIMEOUT_MS,
      }).catch((error: unknown) => {
        link.close();
        throw error;
      });
      const connection = await HcConnection.open(secure, {
        handshakeTimeoutMs: DIAL_TIMEOUT_MS,
        ...(signal === undefined ? {} : { signal }),
      }).catch((error: unknown) => {
        secure.close();
        throw error;
      });

      const entry: PooledEntry = {
        deviceId: ctx.device.device_id,
        hostId: machine.hostId,
        hostName: machine.name,
        connection,
        closeLink: () => secure.close(),
        timer: setTimeout(() => evictEntry(key), IDLE_EVICT_MS),
      };
      entries.set(key, entry);
      rememberLiveIdentity(ctx);
      connection.onClose(() => {
        if (entries.get(key) === entry) {
          clearTimeout(entry.timer);
          entries.delete(key);
          forgetIdentityIfUnused(entry.deviceId);
        }
      });
      return entry;
    })();

    opening.set(key, promise);
    try {
      return await promise;
    } finally {
      if (opening.get(key) === promise) opening.delete(key);
    }
  }

  function orderCandidates(machines: readonly MeshMachine[], deviceId: string): readonly MeshMachine[] {
    return machines.toSorted((a, b) => {
      const aOpen = entries.has(entryKey(deviceId, a.hostId)) ? 0 : 1;
      const bOpen = entries.has(entryKey(deviceId, b.hostId)) ? 0 : 1;
      if (aOpen !== bOpen) return aOpen - bOpen;
      const aOnline = config.checkOnlineHost?.(a.hostId) === true ? 0 : 1;
      const bOnline = config.checkOnlineHost?.(b.hostId) === true ? 0 : 1;
      return aOnline - bOnline;
    });
  }

  async function callOnHost<M extends HcMethod>(
    ctx: ActiveDeviceContext,
    machine: MeshMachine,
    method: M,
    params: HcParams<M>,
    options?: CallOptions,
  ): Promise<HcResult<M>> {
    const entry = await openHost(ctx, machine, options?.signal);
    const callOptions: CallOptions = {
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
      ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    };
    return (await entry.connection.callByName(method, params, callOptions)) as HcResult<M>;
  }

  async function call<M extends HcMethod>(
    ctx: ActiveDeviceContext,
    method: M,
    params: HcParams<M>,
    options?: {
      readonly machine?: string | undefined;
      readonly signal?: AbortSignal | undefined;
      readonly timeoutMs?: number | undefined;
    },
  ): Promise<HcCallOutcome<M>> {
    if (ctx.machines.length === 0) {
      throw new Error("No mesh host machines are recorded for this MCP device");
    }
    const callOptions: CallOptions = {
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
      ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    };

    const requestedMachine = options?.machine?.trim();
    const directTarget =
      requestedMachine !== undefined && requestedMachine !== ""
        ? findMeshMachine(ctx.machines, requestedMachine)
        : undefined;

    if (directTarget !== undefined) {
      const strippedParams = stripOnField(params);
      const result = await invokeWithRetry(ctx, directTarget, method, strippedParams, callOptions);
      return { targetHostId: directTarget.hostId, targetHostName: directTarget.name, result };
    }

    const forwardParams =
      requestedMachine !== undefined && requestedMachine !== ""
        ? ({ ...params, on: requestedMachine } as HcParams<M>)
        : params;
    const candidates = orderCandidates(ctx.machines, ctx.device.device_id);
    const tryIndex = async (index: number, lastError?: unknown): Promise<HcCallOutcome<M>> => {
      const candidate = candidates[index];
      if (candidate === undefined) {
        throw lastError instanceof Error ? lastError : new Error("No online mesh host could be reached");
      }
      try {
        const result = await invokeWithRetry(ctx, candidate, method, forwardParams, callOptions);
        return { targetHostId: candidate.hostId, targetHostName: candidate.name, result };
      } catch (error) {
        if (options?.signal?.aborted === true) throw error;
        return tryIndex(index + 1, error);
      }
    };
    return tryIndex(0);
  }

  async function invokeWithRetry<M extends HcMethod>(
    ctx: ActiveDeviceContext,
    machine: MeshMachine,
    method: M,
    params: HcParams<M>,
    callOptions: CallOptions,
  ): Promise<HcResult<M>> {
    const key = entryKey(ctx.device.device_id, machine.hostId);
    try {
      const entry = await openHost(ctx, machine, callOptions.signal);
      return (await entry.connection.callByName(method, params, callOptions)) as HcResult<M>;
    } catch (error) {
      if (!(error instanceof HcConnectionClosedError)) throw error;
      evictEntry(key);
      const entry = await openHost(ctx, machine, callOptions.signal);
      return (await entry.connection.callByName(method, params, callOptions)) as HcResult<M>;
    }
  }

  return {
    call,
    callOnHost,
    parseMachines: (device) => extractMeshMachines(parseRecords(device.records_json)),
    async revokeDeviceSession(deviceId: string): Promise<void> {
      const live = liveIdentities.get(deviceId);
      liveIdentities.delete(deviceId);
      for (const [key, entry] of entries) {
        if (entry.deviceId === deviceId) evictEntry(key);
      }
      if (live !== undefined) {
        try {
          await bestEffortRosterLeave({
            machines: live.machines,
            relayUrl: live.relayUrl,
            origin: config.origin,
            localRelayUrl: config.localRelayUrl,
            sign: live.sign,
            noise: live.noise,
            displayName: live.displayName,
            checkOnlineHost: config.checkOnlineHost,
          });
        } catch {
          // Best-effort only; OAuth tokens and envelopes are already revoked.
        } finally {
          live.sign.secretKey.fill(0);
          live.noise.secretKey.fill(0);
        }
      }
    },
    close(): void {
      for (const key of Array.from(entries.keys())) evictEntry(key);
      for (const live of liveIdentities.values()) {
        live.sign.secretKey.fill(0);
        live.noise.secretKey.fill(0);
      }
      liveIdentities.clear();
    },
  };
}

function stripOnField<T extends object>(params: T): T {
  if (!("on" in params)) return params;
  const copy: Record<string, unknown> = { ...params };
  delete copy["on"];
  return copy as T;
}
