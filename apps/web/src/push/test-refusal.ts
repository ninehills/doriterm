import { machineMuted, NOTICE_EVENTS, type RouteCores } from "@doriface/protocol";
import { t } from "@doriface/ui";
import type { PushView } from "./push-settings.ts";

/** What Send test checks before it shows a notice in the desktop app. */
export interface TestGates {
  readonly view: Pick<PushView, "on" | "prefs" | "retry">;
  /** The event feed is open. */
  readonly following: boolean;
  /** The added machines the feed reports a live terminal on. */
  readonly machines: readonly (string | undefined)[];
  /** The connected core's ids, which mutes are kept by (#2567); none until read. */
  readonly cores: RouteCores | undefined;
  /** The connected host's core as its hello names it: the machine with no name in the feed. */
  readonly hostName: () => string;
}

/** Why Send test shows nothing, past the gates an agent's notice passes, so a pass means one would show; or undefined. */
export function testRefusal({ view, following, machines: added, cores, hostName }: TestGates): string | undefined {
  const { on, prefs, retry } = view;
  if (!on) return t("Notifications are off.");
  if (!following) {
    return retry === null
      ? t("Doriterm is not following the agents yet: it is not connected to the host.")
      : t("Doriterm is not following the agents: {reason}.", { reason: retry.reason });
  }
  if (!NOTICE_EVENTS.some((kind) => prefs.events[kind]))
    return t("Every event is turned off, so no agent would notify.");
  // The connected host's core is not the computer this app runs on (#1121): it is heard beside every added machine the
  // feed reports, and only every one of them muted leaves no agent notice that would show (#1120).
  const machines = new Set<string | undefined>([undefined, ...added]);
  if (cores === undefined || ![...machines].every((machine) => machineMuted(prefs.muted, machine, cores))) {
    return undefined;
  }
  // Only machines running a terminal right now are counted, so the refusal says so: one added later still notifies (#1893).
  return machines.size === 1
    ? t("Notifications from {host} are turned off, and no other machine is running a terminal right now.", {
        host: hostName(),
      })
    : t("Notifications from every machine running a terminal right now are turned off.");
}
