import {
  classifyEndpoint,
  type DirectCandidate,
  MultipathController,
  type MultipathPolicy,
  type OpenDirectSocket,
  type PathChangeEvent,
} from "@doriface/relay-client";
import type { ConnectionPath, DirectKind, OpenConnection } from "./connect.ts";
import { parseDirectAddress } from "./direct-address.ts";
import { openForwardedSocket } from "./direct-forward.ts";
import { directPathAvailable } from "./direct-switch.ts";
import type { ConnectionSettings } from "./settings.ts";

/** Desktop multipath probe & switch cadence: immediate relay connect, fast first probe, exponential backoff. */
export const DESKTOP_MULTIPATH_POLICY: MultipathPolicy = {
  initialProbeDelayMs: 500,
  backoffMs: [15_000, 30_000, 60_000],
  pingCount: 3,
  pingIntervalMs: 150,
  probeTimeoutMs: 2_000,
  switchTimeoutMs: 1_500,
  rttAdvantageMs: 10,
  fastDirectRttMs: 35,
};

export interface MultipathStoreOptions {
  readonly policy?: MultipathPolicy | undefined;
  readonly openDirect?: OpenDirectSocket | undefined;
  readonly enabled?: boolean | undefined;
}

export interface MultipathStatePatch {
  readonly path: ConnectionPath;
  readonly directKind?: DirectKind | undefined;
  readonly directRttMs?: number | undefined;
}

/** Normalises and deduplicates direct candidate URLs from Noise Message 2 `lanUrls`, settings, and live updates. */
export function collectDirectCandidates(
  lanUrls: readonly string[],
  directUrl: string,
  extraUrls: readonly string[] = [],
): DirectCandidate[] {
  const byUrl = new Map<string, DirectCandidate>();
  const add = (raw: string, advertised: boolean): void => {
    const parsed = parseDirectAddress(raw);
    if (!parsed.usable) return;
    const existing = byUrl.get(parsed.url);
    if (existing !== undefined) {
      if (advertised && existing.advertised !== true) {
        byUrl.set(parsed.url, { ...existing, advertised: true });
      }
      return;
    }
    byUrl.set(parsed.url, {
      url: parsed.url,
      kind: classifyEndpoint(parsed.url),
      ...(advertised ? { advertised: true } : {}),
    });
  };
  if (directUrl.trim() !== "") add(directUrl, true);
  for (const url of lanUrls) add(url, false);
  for (const url of extraUrls) add(url, false);
  return [...byUrl.values()];
}

export function pathPatchFromEvent(event: PathChangeEvent): MultipathStatePatch {
  if (event.path === "direct" && event.transport !== "relay") {
    return {
      path: "direct",
      directKind: event.transport,
      ...(event.rttMs === undefined ? {} : { directRttMs: Math.max(1, Math.round(event.rttMs)) }),
    };
  }
  return { path: "relay" };
}

export interface MultipathHooks {
  readonly onPathChange: (event: PathChangeEvent) => void;
  readonly onFallbackError: (error: Error) => void;
  readonly options?: MultipathStoreOptions | undefined;
}

export interface DesktopMultipath {
  readonly currentPath: () => PathChangeEvent;
  readonly triggerProbe: () => void;
  readonly updateCandidates: (extraUrls: readonly string[]) => void;
  readonly setRelayRtt: (rttMs: number | undefined) => void;
  readonly restartOnRelay: () => void;
  readonly stop: () => void;
}

/**
 * Attaches a {@link MultipathController} to an open session when running inside the desktop shell.
 * Returns `null` in regular browsers (relay-only) or for loopback connections without a Noise session.
 */
export function startDesktopMultipath(
  opened: OpenConnection,
  settings: ConnectionSettings,
  hooks: MultipathHooks,
): DesktopMultipath | null {
  const { session } = opened;
  if (session === undefined) return null;
  const enabled = hooks.options?.enabled ?? directPathAvailable();
  if (!enabled) return null;

  const policy = hooks.options?.policy ?? DESKTOP_MULTIPATH_POLICY;
  const openDirect = hooks.options?.openDirect ?? openForwardedSocket;
  let extraUrls: readonly string[] = [];
  let relayRttMs: number | undefined;
  let stopped = false;
  let current: PathChangeEvent =
    opened.path === "direct"
      ? {
          path: "direct",
          transport: opened.directKind ?? "lan",
          ...(opened.directRttMs === undefined ? {} : { rttMs: opened.directRttMs }),
        }
      : { path: "relay", transport: "relay" };
  let controller: MultipathController | null = null;

  const currentCandidates = (): DirectCandidate[] =>
    collectDirectCandidates(session.secure.lanUrls, settings.directUrl, extraUrls);

  const spawn = (initialPath: PathChangeEvent): void => {
    if (stopped) return;
    controller?.stop();
    current = initialPath;
    controller = new MultipathController({
      session: session.secure,
      policy,
      openDirect,
      openRelay: session.redial,
      initialCandidates: currentCandidates(),
      initialPath,
      ...(relayRttMs === undefined ? {} : { initialRelayRttMs: relayRttMs }),
      onPathChange: (event) => {
        current = event;
        hooks.onPathChange(event);
      },
      onError: (error) => {
        if (current.path === "direct" && session.secure.detached) {
          controller?.stop();
          controller = null;
          current = { path: "relay", transport: "relay" };
          hooks.onFallbackError(error);
        }
      },
    });
  };

  spawn(current);

  return {
    currentPath: () => controller?.currentPath() ?? current,
    triggerProbe: () => controller?.triggerProbe(),
    updateCandidates: (urls) => {
      extraUrls = urls;
      controller?.updateCandidates(currentCandidates());
    },
    setRelayRtt: (rttMs) => {
      relayRttMs = rttMs;
      controller?.setRelayRtt(rttMs);
    },
    restartOnRelay: () => {
      if (stopped) return;
      if (controller === null) spawn({ path: "relay", transport: "relay" });
      else controller.triggerProbe();
    },
    stop: () => {
      stopped = true;
      controller?.stop();
      controller = null;
    },
  };
}
