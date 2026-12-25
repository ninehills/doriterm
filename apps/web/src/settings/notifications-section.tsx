import type { HcConnection } from "@doriface/client";
import {
  migrateMuted,
  muteKey,
  NOTICE_EVENTS,
  type NoticeEvent,
  type PushPrefs,
  routeCores,
  type Terminal,
} from "@doriface/protocol";
import { Button, Notice, SettingRow, Switch, useT } from "@doriface/ui";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useConnection } from "../connection/store.ts";
import { type DesktopNotices, desktopNotices } from "../push/desktop-notices.ts";
import { pushSettings, type PushView } from "../push/push-settings.ts";
import { useMachineOrder } from "../workspace/use-machine-order.ts";
import { useMachines } from "../roster/use-machines.ts";
import { noticeControls } from "./notice-controls.ts";
import { sectionStackClass } from "./row-classes.ts";
import { Subgroup } from "./settings-layout.tsx";

const NO_TERMINALS: readonly Terminal[] = [];

const EVENT_ROWS: Readonly<Record<NoticeEvent, { readonly title: string; readonly description: string }>> = {
  input: { title: "An agent asks for input", description: "It stopped to ask you something." },
  permission: {
    title: "An agent asks for permission",
    description: "With Allow and Deny on the notification where this device shows them.",
  },
  done: { title: "An agent finishes its turn", description: "It is done and waiting for what comes next." },
  error: { title: "An agent stops with an error", description: "Its turn ended in an error." },
};

const UNSUPPORTED: Readonly<Record<Exclude<PushView["support"], "supported">, { title: string; body: string }>> = {
  "install-first": {
    title: "Add Doriterm to your Home Screen first",
    body: "On iPhone and iPad, notifications work in the installed app. In Safari, tap Share, then Add to Home Screen, and turn notifications on from there.",
  },
  "desktop-app": {
    title: "This computer cannot show notifications",
    body: "Doriterm found no notification service on this system. On Linux, start your desktop's notification daemon, then come back here.",
  },
  unsupported: {
    title: "This browser cannot show notifications from Doriterm",
    body: "Open Doriterm in a current Chrome, Edge, Firefox or Safari to turn them on.",
  },
};

/** Web push or, in the desktop app, its native notifications: one Settings section drives either. */
type NoticeSettings = Pick<DesktopNotices, "subscribe" | "view" | "load" | "turnOn" | "turnOff" | "setPrefs" | "test">;
const settings: NoticeSettings = desktopNotices ?? pushSettings;
const desktop = desktopNotices !== null;

/** The agents in a wanted state as the feed last told, kept live: the trigger announces changes, never a state already held. */
function waitingText(view: PushView, tr: ReturnType<typeof useT>): string {
  if (view.waiting === null) return "";
  if (view.waiting === 0) return ` ${tr("No agent is waiting right now; you hear about changes from now on.")}`;
  return view.waiting === 1
    ? ` ${tr("1 agent is already waiting and will not be announced again; you hear about changes from now on.")}`
    : ` ${tr("{count} agents are already waiting and will not be announced again; you hear about changes from now on.", { count: view.waiting })}`;
}

function desktopStatusText(view: PushView, tr: ReturnType<typeof useT>): string {
  if (view.permission === "denied") {
    return tr(
      "Blocked by this computer: it does not show Doriterm's notifications. Allow Doriterm in your system's notification settings (on macOS: System Settings > Notifications > Doriterm), then check again.",
    );
  }
  if (!view.on) {
    return view.permission === "default"
      ? tr(
          "Hear when an agent asks for input or permission, finishes, or stops with an error, while Doriterm runs. This computer asks whether to allow them when the first one is shown.",
        )
      : tr("Hear when an agent asks for input or permission, finishes, or stops with an error, while Doriterm runs.");
  }
  const shown =
    view.permission === "granted"
      ? tr(
          "On. This computer allows Doriterm's notifications; you hear about agents while Doriterm runs, even with its window in the background.",
        )
      : view.permission === "default"
        ? tr("On. This computer asks whether to allow Doriterm's notifications when the first one is shown.")
        : tr(
            "On. This computer decides whether Doriterm's notifications appear. If none do, allow Doriterm in your system's notification settings (on macOS: System Settings > Notifications > Doriterm), then check again.",
          );
  return shown + waitingText(view, tr);
}

function statusText(view: PushView, tr: ReturnType<typeof useT>): string {
  if (desktop) return desktopStatusText(view, tr);
  if (view.on) return tr("On. You hear about agents even with Doriterm closed.");
  if (view.permission === "denied") {
    return tr("Blocked for this site. Allow notifications in this browser's site settings, then come back here.");
  }
  return tr(
    "Hear when an agent asks for input or permission, finishes, or stops with an error, even with Doriterm closed.",
  );
}

function MachineMutes({
  connection,
  prefs,
  disabled,
}: {
  readonly connection: HcConnection;
  readonly prefs: PushPrefs;
  readonly disabled: boolean;
}) {
  const tr = useT();
  // A mute is kept by the machine's permanent core id, so it holds through every host (#2567); the machines are listed
  // in the order the person put them, whichever host the page goes through.
  const { entries, views } = useMachines(connection, NO_TERMINALS);
  const ordered = useMachineOrder(connection, entries).entries;
  const self = connection.hello.core.id;
  const muted = useMemo(() => migrateMuted(prefs.muted, routeCores(self, views)), [prefs.muted, self, views]);
  const mutedKeys = useMemo(() => new Set(muted), [muted]);
  const machines = ordered.map((entry) => ({ id: entry.id, key: muteKey(entry.core), name: entry.name }));
  const setMuted = (key: string, heard: boolean): void => {
    const next = heard ? muted.filter((entry) => entry !== key) : [...muted, key];
    void settings.setPrefs({ ...prefs, muted: next });
  };
  return (
    <ul aria-label={tr("Machines")} className="flex flex-col">
      {machines.map((machine) => (
        <li key={machine.id}>
          <SettingRow
            inline
            title={
              <span className="block truncate" title={machine.name}>
                {machine.name}
              </span>
            }
            control={
              <Switch
                aria-label={tr("Notifications from {name}", { name: machine.name })}
                data-push-machine={machine.key}
                disabled={disabled}
                checked={!mutedKeys.has(machine.key)}
                onCheckedChange={(heard) => setMuted(machine.key, heard)}
              />
            }
          />
        </li>
      ))}
    </ul>
  );
}

/** Settings > Notifications: the permission is asked for only from Turn on. */
export function NotificationsSection() {
  const tr = useT();
  const view = useSyncExternalStore(settings.subscribe, () => settings.view);
  const state = useConnection();
  useEffect(() => {
    void settings.load();
  }, []);
  if (view.support !== "supported") {
    const reason = UNSUPPORTED[view.support];
    return (
      <div data-push-state={view.support}>
        <Notice tone="info" title={tr(reason.title)}>
          {tr(reason.body)}
        </Notice>
      </div>
    );
  }
  const blocked = view.permission === "denied";
  const controls = noticeControls(view, desktop);
  const off = !controls.editable;
  const setEvent = (event: NoticeEvent, on: boolean): void =>
    void settings.setPrefs({ ...view.prefs, events: { ...view.prefs.events, [event]: on } });
  return (
    <div className={sectionStackClass} data-push-state={blocked ? "blocked" : view.on ? "on" : "off"}>
      <div className="flex flex-col">
        <SettingRow
          id="setting-notifications-toggle"
          title={tr("Notifications on this device")}
          description={statusText(view, tr)}
          control={
            <div className="flex gap-2">
              {controls.actions.map((action) =>
                action === "check-again" ? (
                  <Button
                    key={action}
                    loading={controls.running === action}
                    disabled={view.busy !== null}
                    onClick={() => void settings.load()}
                  >
                    {tr("Check again")}
                  </Button>
                ) : action === "turn-off" ? (
                  <Button
                    key={action}
                    loading={controls.running === action}
                    disabled={view.busy !== null}
                    onClick={() => void settings.turnOff()}
                  >
                    {tr("Turn off")}
                  </Button>
                ) : (
                  <Button
                    key={action}
                    variant="primary"
                    loading={controls.running === action}
                    disabled={controls.turnOnDisabled}
                    onClick={() => void settings.turnOn()}
                  >
                    {tr("Turn on")}
                  </Button>
                ),
              )}
            </div>
          }
        />
        <SettingRow
          id="setting-notifications-test"
          title={tr("Send a test notification")}
          description={
            view.tested
              ? tr("Sent. It should appear in a moment.")
              : desktop
                ? tr("Runs the checks an agent's notification passes, whichever machine it runs on, then shows one.")
                : tr("Checks that this device gets them.")
          }
          control={
            <Button disabled={off} loading={controls.running === "test"} onClick={() => void settings.test()}>
              {tr("Send test")}
            </Button>
          }
        />
      </div>
      {view.error === null ? null : (
        <Notice tone="error" title={tr("Notifications")}>
          {view.error}
        </Notice>
      )}
      {view.retry === null ? null : (
        <Notice tone="warning" title={tr("Following the agents again")}>
          {tr("Could not follow the agents: {reason}. Trying again in {seconds} s.", {
            reason: view.retry.reason,
            seconds: Math.ceil(view.retry.inMs / 1000),
          })}
        </Notice>
      )}
      <Subgroup id="push-events" title={tr("Notify me when")}>
        {NOTICE_EVENTS.map((event) => (
          <SettingRow
            key={event}
            inline
            title={tr(EVENT_ROWS[event].title)}
            description={tr(EVENT_ROWS[event].description)}
            control={
              <Switch
                aria-label={tr(EVENT_ROWS[event].title)}
                data-push-event={event}
                disabled={off}
                checked={view.prefs.events[event]}
                onCheckedChange={(on) => setEvent(event, on)}
              />
            }
          />
        ))}
      </Subgroup>
      {state.phase === "open" ? (
        <Subgroup id="push-machines" title={tr("From these machines")}>
          <MachineMutes connection={state.connection} prefs={view.prefs} disabled={off} />
        </Subgroup>
      ) : null}
      <p className="text-prose text-pretty text-muted-foreground">
        {desktop
          ? tr("A notification carries no command or output. Clicking one opens the session it is about.")
          : tr(
              "A notification carries no command or output. When you open one, your host tells this device which session it is about over the encrypted connection.",
            )}
      </p>
    </div>
  );
}
