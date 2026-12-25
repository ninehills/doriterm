import {
  eventAddress,
  type HcEvent,
  machineMuted,
  type NoticeEvent,
  type PushPrefs,
  type RouteCores,
  type Status,
  type Terminal,
} from "@doriface/protocol";
import { machineOf } from "../workspace/model.ts";

/**
 * The host's push trigger (apps/host/src/push/trigger.ts) as the desktop app runs it on its own event feed, so a
 * desktop notification comes on exactly what a web push comes on.
 */
export function noticeKindOf(status: Status | null | undefined): NoticeEvent | undefined {
  switch (status?.state) {
    case "blocked":
      return status.kind === "permission" ? "permission" : "input";
    case "done":
      return "done";
    case "error":
      return "error";
    default:
      return undefined;
  }
}

export interface Trigger {
  readonly terminal: string;
  /** The added machine it runs on; undefined on this host's core. */
  readonly machine: string | undefined;
  readonly kind: NoticeEvent;
}

/** One terminal notices one kind at most this often, so an agent flapping between states is one notice. */
export const REPEAT_MS = 30_000;

/** Only a change into a state that asks for someone counts; a snapshot sets each terminal's state and announces nothing. */
export class NoticeTrigger {
  readonly #kinds = new Map<string, NoticeEvent | undefined>();
  readonly #last = new Map<string, { readonly kind: NoticeEvent; readonly at: number }>();

  baseline(terminals: readonly Terminal[]): void {
    this.#kinds.clear();
    for (const terminal of terminals) {
      if (terminal.state === "live") this.#kinds.set(terminal.address, noticeKindOf(terminal.status));
    }
  }

  /** The machines with a live terminal in the feed: where an agent's notice can come from right now. */
  machines(): readonly (string | undefined)[] {
    const machines = new Set<string | undefined>();
    for (const terminal of this.#kinds.keys()) machines.add(machineOf(terminal));
    return [...machines];
  }

  /** Every terminal in a state that asks for someone, as the feed last told: live, so announced ones count too. */
  waiting(): readonly Trigger[] {
    const hits: Trigger[] = [];
    for (const [terminal, kind] of this.#kinds) {
      if (kind !== undefined) hits.push({ terminal, machine: machineOf(terminal), kind });
    }
    return hits;
  }

  event(event: HcEvent, now: number): Trigger | undefined {
    const terminal = eventAddress(event);
    if (terminal === undefined) return undefined;
    if (event.type === "removed" || event.type === "finished") {
      this.#kinds.delete(terminal);
      this.#last.delete(terminal);
      return undefined;
    }
    if (event.type !== "status") return undefined;
    const kind = noticeKindOf(event.data.status);
    const before = this.#kinds.get(terminal);
    this.#kinds.set(terminal, kind);
    if (kind === undefined || kind === before) return undefined;
    const last = this.#last.get(terminal);
    if (last !== undefined && last.kind === kind && now - last.at < REPEAT_MS) return undefined;
    this.#last.set(terminal, { kind, at: now });
    // The machine is read off the address: hc leaves `machine` out of a status event from an added machine (#2567).
    return { terminal, machine: machineOf(terminal), kind };
  }
}

/**
 * Whether a hit is one this device asked to hear: its kind on, its machine not muted, its pane not the one in view.
 * `cores` resolve the hit's machine to the core id mutes are kept by; before they are read, no machine is muted.
 */
export const wanted = (hit: Trigger, prefs: PushPrefs, shown: string | null, cores: RouteCores | undefined): boolean =>
  prefs.events[hit.kind] &&
  !(cores !== undefined && machineMuted(prefs.muted, hit.machine, cores)) &&
  hit.terminal !== shown;
