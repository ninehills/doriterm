import type { DirectTransport } from "@doriface/protocol";
import { INDICATOR_MIN_MS, type ShowTiming, Spinner, StatusBarItem, t, useShownAfter, useT } from "@doriface/ui";
import { Cable, Globe, WifiOff } from "lucide-react";
import type { HcConnection } from "@doriface/client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ConnectionPath } from "../connection/connect.ts";
import type { DirectReason } from "../connection/direct-attempt.ts";
import { useCutOff } from "../roster/line-wait.ts";
import { hostFailure } from "../connection/host-failure.ts";
import { type ConnectionNotice, reconnectingLabel, reconnectingTo, showsConnected } from "./connection-notices.ts";
import { heldOffline } from "../connection/settings.ts";
import { connectionStore, type ConnectionState, useConnection } from "../connection/store.ts";
import { useOnline } from "../pwa/use-online.ts";
import {
  directTransportLabel,
  formatTransportWithRtt,
  transportShortLabel,
  transportWord,
} from "../settings/session-path.ts";
import { useMachineLine } from "../terminal/use-machine-line.ts";
import { machineOf } from "./model.ts";
import { HostDownHelp } from "./host-down-help.tsx";
import { PHONE_LINE, PHONE_LINE_TEXT } from "./phone-line.ts";

function useSecondsUntil(at: number | null, longest: number): number | null {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (at === null) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [at]);
  return at === null ? null : Math.max(1, Math.min(longest, Math.ceil((at - now) / 1000)));
}

/**
 * How long a lost link goes unsaid, and how long its notice then stays. The page keeps the screen it had, resumes the
 * session by itself and reads back what it missed (history-backfill.ts), so a blip, a handover or a host restart needs
 * nothing from the person and says nothing. Only an outage past 10 s is said, in one small item outside the terminal,
 * and half a second on screen keeps it from blinking (#2853, #2033).
 */
const LINK_NOTICE_TIMING: ShowTiming = { delayMs: 10_000, minMs: INDICATOR_MIN_MS };

/**
 * What to say about the workspace's connection while it is not usable, or null while it is: said only once the link
 * has been gone for {@link LINK_NOTICE_TIMING}, so a blip that recovers shows nothing and none blinks (#2768). A phone's
 * network drops for a moment on every handover, while its session carries on, so Offline waits too (#2853).
 */
export function useConnectionNotice(): ConnectionNotice | null {
  const notice = useCurrentNotice();
  const shown = useOutageShown("link", notice === null ? null : "link");
  return useHeldNotice(notice, shown);
}

/**
 * The machine of the terminal in view while its line has been down for {@link LINK_NOTICE_TIMING}, else null: hc
 * redials by itself and the keys typed meanwhile wait for it, so a line back within that time says nothing.
 */
function useAwayShown(away: string | null): string | null {
  const shown = useOutageShown("machine", away);
  return useHeldNotice(away, shown);
}

function useHeldNotice<T>(notice: T | null, shown: boolean): T | null {
  const last = useRef<T | null>(null);
  useLayoutEffect(() => {
    if (notice !== null) last.current = notice;
  }, [notice]);
  return shown ? (notice ?? last.current) : null;
}

/** An outage is due once past its delay: then it shows at once, and stays its minimum. */
const OUTAGE_SHOWN: ShowTiming = { delayMs: 0, minMs: LINK_NOTICE_TIMING.minMs };

/** The outage under way of each kind (the session's link, the line to the machine in view) and when it began. */
const outages = new Map<"link" | "machine", { readonly key: string; readonly since: number }>();

/**
 * Whether an outage is said yet: past {@link LINK_NOTICE_TIMING} from when it began, not from when this view mounted, so
 * a screen that mounts during a long outage (a phone moving between its screens, a window crossing the phone width)
 * says it at once instead of going quiet for another 10 s (#2033).
 */
function useOutageShown(kind: "link" | "machine", key: string | null): boolean {
  if (key === null) outages.delete(kind);
  else if (outages.get(kind)?.key !== key) outages.set(kind, { key, since: Date.now() });
  const since = outages.get(kind)?.since;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (since === undefined) return undefined;
    const left = LINK_NOTICE_TIMING.delayMs - (Date.now() - since);
    if (left <= 0) {
      setNow(Date.now());
      return undefined;
    }
    const timer = setTimeout(() => setNow(Date.now()), left);
    return () => clearTimeout(timer);
  }, [since]);
  const due = since !== undefined && now - since >= LINK_NOTICE_TIMING.delayMs;
  return useShownAfter(due, OUTAGE_SHOWN);
}

function useCurrentNotice(): ConnectionNotice | null {
  const tr = useT();
  const state = useConnection();
  const online = useOnline();
  const failed = state.phase === "failed" ? state : null;
  const seconds = useSecondsUntil(failed?.retryAt ?? null, Math.ceil((failed?.retryInMs ?? 0) / 1000));
  if (heldOffline(online, connectionStore.settings, false))
    return {
      label: tr("Offline"),
      detail: tr("Offline. Reconnects when the network is back."),
      offline: true,
    };
  // The session's socket dropped and the session is carried on over a new one: the workspace stays as it is meanwhile.
  // A dial that failed meanwhile says why and what to do, in the words Settings uses (#2426), never a socket's message.
  if (state.phase === "open" && state.resuming === true) {
    const why =
      state.resumeFailure === undefined ? tr("the session carries on where it was.") : hostFailure(state.resumeFailure);
    const to = reconnectingTo(connectionStore.settings);
    return {
      label: reconnectingLabel(to, null),
      detail:
        to === ""
          ? tr("Reconnecting: {reason}", { reason: why })
          : tr("Reconnecting to {machine}: {reason}", { machine: to, reason: why }),
      offline: false,
    };
  }
  if (state.phase === "open" || state.phase === "unconfigured" || state.phase === "host-failed" || state.stale === null)
    return null;
  const label = reconnectingLabel(reconnectingTo(connectionStore.settings), seconds);
  if (failed === null) return { label, detail: label, offline: false };
  const why = failed.settling === true ? failed.error.message : hostFailure(failed.error);
  return { label, detail: `${label}. ${why}`, offline: false };
}

/**
 * The added machine the terminal in view runs on, while its line is down: keys typed meanwhile wait for it (HeldInput,
 * #1489). Said beside the terminal, in the status bar or the phone's line, never drawn over its output (#2464).
 */
const machineNotice = (away: MachineAway, why: string | null): ConnectionNotice => {
  if (away.offline) {
    const detail = t("Offline. Reconnects to {name} when the network is back. Your typing will be sent.", {
      name: away.machine,
    });
    return { label: t("Offline"), detail, offline: true };
  }
  const sentence = t("Reconnecting to {name}. Your typing will be sent.", { name: away.machine });
  return { label: sentence, detail: why ?? sentence, offline: false };
};

/** The added machine of the terminal in view while it cannot be reached, and whether a lost network is why. */
export interface MachineAway {
  readonly machine: string;
  readonly offline: boolean;
}

/**
 * The added machine of the terminal in view while it cannot be reached, past {@link LINK_NOTICE_TIMING}: its line is
 * down, or the network is gone. That line crosses the network even when the workspace's own link stays on this computer,
 * so a loopback workspace says Offline for it under the same rule as every other link (heldOffline, #2283).
 */
export function useMachineAway(connection: HcConnection, address: string, shown: boolean): MachineAway | null {
  const online = useOnline();
  const lineDown = useMachineLine(connection, address, shown);
  const machine = shown ? (machineOf(address) ?? null) : null;
  const offline = machine !== null && heldOffline(online, connectionStore.settings, true);
  const away = useAwayShown(offline ? machine : lineDown);
  return away === null ? null : { machine: away, offline };
}

const glyph = (notice: ConnectionNotice, box: "size-3.5" | "size-4") => (
  <span className={`flex shrink-0 items-center justify-center ${box}`}>
    {notice.offline ? <WifiOff aria-hidden /> : <Spinner />}
  </span>
);

/**
 * Status bar item while the workspace on screen is offline or waits for its connection; typing meanwhile is kept. The
 * page reconnects by itself, so it offers nothing to press: the whole sentence is its tooltip.
 */
export function ReconnectStatus() {
  const notice = useConnectionNotice();
  if (notice === null) return null;
  return (
    <span role="status" className="flex min-w-0" title={notice.detail}>
      <StatusBarItem icon={glyph(notice, "size-3.5")}>
        <span className="text-foreground">{notice.label}</span>
      </StatusBarItem>
    </span>
  );
}

/**
 * The status bar item while the focused terminal's machine line is down (useMachineLine names that machine); past the
 * grace its tooltip says why it is not back yet (`why`, machine-down.tsx), while hc keeps redialing by itself.
 */
export function MachineLineStatus({ away, why }: { readonly away: MachineAway; readonly why: string | null }) {
  useT();
  const notice = machineNotice(away, why);
  return (
    <span role="status" className="flex min-w-0" title={notice.detail}>
      <StatusBarItem icon={glyph(notice, "size-3.5")}>
        <span className="text-foreground">{notice.label}</span>
      </StatusBarItem>
    </span>
  );
}

/** The status bar item while the focused terminal's machine is offline; its pane offers Try again in place. */
export function MachineOfflineStatus({ machine }: { readonly machine: string }) {
  const tr = useT();
  const text = tr("{name} is offline", { name: machine });
  const notice: ConnectionNotice = { label: text, detail: text, offline: true };
  return (
    <span role="status" data-machine-offline className="flex min-w-0" title={notice.detail}>
      <StatusBarItem icon={glyph(notice, "size-3.5")}>
        <span className="text-foreground">{notice.label}</span>
      </StatusBarItem>
    </span>
  );
}

/**
 * The bar's quiet baseline while the session is open and nothing is wrong (#1456): a change to Reconnecting or Offline
 * then reads against it. At most one connection item shows at a time: this one goes when the line looks down (#5135), and
 * ReconnectStatus comes once the outage has lasted its 10 s.
 */
export function ConnectedStatus() {
  const tr = useT();
  const state = useConnection();
  const notice = useConnectionNotice();
  const cutOff = useCutOff();
  if (cutOff !== null || !showsConnected(state.phase, notice)) return null;
  return (
    <span data-connected className="flex shrink-0">
      <StatusBarItem icon={<span aria-hidden className="size-1.5 shrink-0 rounded-full bg-online" />}>
        {tr("Connected")}
      </StatusBarItem>
    </span>
  );
}

const DIRECT_REASONS: Record<DirectReason, string> = {
  blocked: "this page can't open ws:// to another machine; use wss://",
  "unusable-address": "the saved address can't be used",
  "no-answer": "no answer within 300 ms",
  "could-not-connect": "could not connect",
  "authentication-failed": "the host key did not match",
};

export interface RemoteHopInfo {
  readonly hostName: string;
  readonly machineName: string;
  readonly transport?: DirectTransport | undefined;
  readonly rttMs?: number | undefined;
}

export interface ConnectionPathItemProps {
  readonly state?: ConnectionState | undefined;
  readonly rttMs?: number | undefined;
  readonly remoteHop?: RemoteHopInfo | undefined;
}

function effectivePath(first: ConnectionPath, remote?: DirectTransport): ConnectionPath {
  if (remote === undefined) return first;
  if (first === "relay" || remote === "relay") return "relay";
  if (first === "loopback" && remote === "local") return "loopback";
  return "direct";
}

/**
 * Always-visible transport indicator for the open session: `Local`, `Direct` (`<Cable />`), or `Relay` (`<Globe />`),
 * with tooltip detailing the exact direct class, measured RTT, and remote Mesh hop when focusing another machine.
 */
export function ConnectionPathItem({ state: overrideState, rttMs, remoteHop }: ConnectionPathItemProps = {}) {
  const tr = useT();
  const liveState = useConnection();
  const state = overrideState ?? liveState;
  if (state.phase !== "open") return null;

  const firstWord = tr(transportWord(state.path, state.directKind));
  const firstShort = tr(transportShortLabel(state.path, state.directKind));
  const firstRtt = state.path === "direct" ? (state.directRttMs ?? rttMs) : rttMs;
  const firstWithRtt = formatTransportWithRtt(firstShort, firstRtt);

  const remoteTransport = remoteHop?.transport;
  const shownPath = effectivePath(state.path, remoteTransport);
  const usesRelay = shownPath === "relay";

  let label = firstWord;
  let detail: string;
  if (remoteHop !== undefined && remoteTransport !== undefined) {
    const hopShort = tr(directTransportLabel(remoteTransport));
    const hopWithRtt = formatTransportWithRtt(hopShort, remoteHop.rttMs);
    const hopWord = remoteTransport === "relay" ? tr("Relay") : remoteTransport === "local" ? tr("Local") : hopShort;
    label = hopWord === firstWord ? firstWord : `${firstWord} · ${hopWord}`;
    detail = tr("This device → {host}: {first} · {host} → {machine}: {hop}", {
      host: remoteHop.hostName,
      first: firstWithRtt,
      machine: remoteHop.machineName,
      hop: hopWithRtt,
    });
  } else {
    const reason = state.path === "relay" ? state.directReason : undefined;
    detail = reason === undefined ? firstWithRtt : `${firstWithRtt} · ${tr(DIRECT_REASONS[reason])}`;
  }

  return (
    <span data-connection-path={shownPath} className="flex shrink-0" title={detail}>
      <StatusBarItem icon={usesRelay ? <Globe aria-hidden /> : <Cable aria-hidden />}>{label}</StatusBarItem>
    </span>
  );
}

/**
 * The phone has no status bar: on a list screen, the same notice as one line under the header, only while there is one.
 * A terminal's screen says it in its header's own second line instead (phone-terminal-line.tsx), so the terminal keeps
 * its rows (#2853).
 */
export function ConnectionLine() {
  const notice = useConnectionNotice();
  if (notice === null) return null;
  return (
    <>
      <NoticeLine notice={notice} />
      <HostDownHelp phone />
    </>
  );
}

/** One short line, never wrapped: the page reconnects by itself, so the line only says it does, with nothing to press. */
function NoticeLine({ notice }: { readonly notice: ConnectionNotice }) {
  return (
    <div className={PHONE_LINE}>
      <p
        role="status"
        className={`${PHONE_LINE_TEXT} [&_svg:not([data-slot=spinner])]:mt-0.5 [&_svg:not([data-slot=spinner])]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground`}
      >
        {glyph(notice, "size-4")}
        <span className="min-w-0 truncate" title={notice.detail}>
          {notice.label}
        </span>
      </p>
    </div>
  );
}
