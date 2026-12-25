import type { PathChangeEvent } from "@doriface/relay-client";
import { trackSessionResumed } from "../telemetry/track.ts";
import type { ConnectionPath, OpenConnection } from "./connect.ts";
import { type DesktopMultipath, type MultipathStoreOptions, startDesktopMultipath } from "./multipath-wiring.ts";
import { SessionResumer } from "./session-resume.ts";
import type { ConnectionSettings } from "./settings.ts";
import type { ReconnectSight } from "./visibility-watch.ts";
import type { UnprovenLinks } from "./wake.ts";

export interface ResumeWiringHooks {
  /** The store's open state says the session is being carried on (true) or is carried on or given up (false). */
  readonly resuming: (on: boolean) => void;
  /** Where the connection is listed while its session is being carried on, so typed input waits (#1370). */
  readonly links: UnprovenLinks;
  /** Settings for this host (used by Desktop multipath to include any saved directUrl candidate). */
  readonly settings?: ConnectionSettings | undefined;
  /** Desktop multipath overrides (fast policy / custom socket opener in tests). */
  readonly multipath?: MultipathStoreOptions | undefined;
  /** Fires whenever Desktop multipath hot-switches between Relay and Direct. */
  readonly onPathChange?: ((event: PathChangeEvent) => void) | undefined;
  /** A dial to carry the session on failed and another follows. */
  readonly failed?: ((error: Error) => void) | undefined;
  readonly log?: ((line: string) => void) | undefined;
  /** Page visibility and window wake signals; defaults to global `document` and `window`. */
  readonly sight?: ReconnectSight | undefined;
}

/** A connection's session resume and desktop multipath controller: stops cleanly with the connection. */
export interface ResumeWiring {
  readonly resumer: SessionResumer;
  /** The link under the connection is gone or silent: true when the session took the loss and is being carried on. */
  readonly lost: (reason: Error) => boolean;
  readonly currentPath: () => ConnectionPath;
  readonly triggerProbe: () => void;
  readonly updateCandidates: (extraUrls: readonly string[]) => void;
  readonly setRelayRtt: (rttMs: number | undefined) => void;
  readonly stop: () => void;
}

/**
 * Lets a connection's session outlive its socket (contract v1.11) and, inside the desktop shell, attaches
 * {@link MultipathController} for background direct probing, lossless `switchLink()` upgrades, and 0 ms fallback to the
 * relay on direct disconnects. Null for a connection with no session (the loopback path).
 */
export function wireResume(opened: OpenConnection, hooks: ResumeWiringHooks): ResumeWiring | null {
  const { session, connection } = opened;
  if (session === undefined) return null;
  let multipath: DesktopMultipath | null = null;
  let directFallbackPending = false;

  const resumer = new SessionResumer(session, {
    resuming: (on) => {
      if (on) hooks.links.start(connection);
      hooks.resuming(on);
      // Carried on: what waited is written to the same stream. Given up: what waited goes to the next connection's stream.
      // The session is detached still then, and closed only after this: written into it now, input would go with it.
      if (!on) hooks.links.settle(connection, !session.secure.closed && !session.secure.detached);
    },
    carried: () => {
      connection.carriedOn();
      trackSessionResumed(multipath?.currentPath().path ?? opened.path);
      multipath?.restartOnRelay();
    },
    failed: hooks.failed,
    log: hooks.log,
    sight: hooks.sight,
  });

  session.secure.allowResume();
  // Registered before MultipathController so a direct-path drop holds input and hands 0 ms recovery to MultipathController
  // without racing a duplicate SessionResumer dial.
  const unsubscribe = session.secure.onDetached((reason) => {
    if (multipath !== null && multipath.currentPath().path === "direct") {
      directFallbackPending = true;
      hooks.links.start(connection);
      return;
    }
    resumer.start(reason);
  });

  if (hooks.settings !== undefined) {
    multipath = startDesktopMultipath(opened, hooks.settings, {
      options: hooks.multipath,
      onPathChange: (event) => {
        if (directFallbackPending && event.path === "relay") {
          directFallbackPending = false;
          hooks.links.settle(connection, !session.secure.closed);
        }
        hooks.onPathChange?.(event);
      },
      onFallbackError: (error) => {
        directFallbackPending = false;
        hooks.onPathChange?.({ path: "relay", transport: "relay" });
        if (session.secure.detached && !session.secure.closed) {
          resumer.start(error);
        } else {
          hooks.links.settle(connection, !session.secure.closed);
        }
      },
    });
  }

  return {
    resumer,
    lost: (reason) => session.secure.lost(reason),
    currentPath: () => multipath?.currentPath().path ?? opened.path,
    triggerProbe: () => multipath?.triggerProbe(),
    updateCandidates: (extraUrls) => multipath?.updateCandidates(extraUrls),
    setRelayRtt: (rttMs) => multipath?.setRelayRtt(rttMs),
    stop: () => {
      multipath?.stop();
      multipath = null;
      unsubscribe();
      resumer.stop();
      if (directFallbackPending) {
        directFallbackPending = false;
        hooks.links.settle(connection, false);
      }
    },
  };
}
