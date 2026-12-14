import type { HcConnection } from "@doriface/client";
import type { MachineView, Terminal } from "@doriface/protocol";
import { Button, Dialog, t, useT, useToastManager } from "@doriface/ui";
import { useEffect, useRef, useState } from "react";
import { useTerminalConfig } from "../ghostty/config-store.ts";
import { single } from "../ghostty/config.ts";
import { terminalInput } from "./focus-targets.ts";
import { borrowed, endedWith, type LayoutTab } from "./layout-model.ts";
import { asksBeforeClosing } from "./model.ts";
import { titleAndProgram, useShown } from "./use-shown.ts";
import { routedPendingEnds } from "./pending-ends.ts";
import { recordedEnd } from "./resume-ends.ts";
import { sessionCalls } from "./session-actions.ts";

export interface CloseTabDialogProps {
  readonly connection: HcConnection;
  /** The machines as last listed, read when End runs (#2314): a prop, so this dialog never re-renders on a machines update of its own (#2076). */
  readonly views: readonly MachineView[];
  readonly terminals: readonly Terminal[];
  readonly tab: LayoutTab;
  /** The space whose last tab this is: closing it closes the space, as herdr-app's `tab.close`, and always asks first. */
  readonly space?: { readonly name: string };
  /** Several tabs closing together (#1561): `tab` holds all their panes, and the question names how many tabs. */
  readonly tabs?: number;
  /** Takes the tab out of the layout: at once, while its sessions end behind it. */
  readonly onClosed: () => void;
  readonly onDone: () => void;
  /** A session whose End failed keeps running, so its later end drops its pane again. */
  readonly onKept: (address: string) => void;
}

const countedTabs = (count: number): string => (count === 1 ? t("1 tab") : t("{count} tabs", { count }));
const countedTerminals = (count: number): string => (count === 1 ? t("1 terminal") : t("{count} terminals", { count }));

/**
 * Why the Ends that failed did not, and where the sessions they kept are shown again: the tab is gone as they fail, so
 * they run with no tab to show them until they are adopted again, a few seconds after End takes its mark off them
 * (#1278, #2122).
 */
function endsFailed(failed: number, cause: unknown): { readonly title: string; readonly description: string } {
  const why = (cause instanceof Error ? cause.message : String(cause)).replace(/\.$/, "");
  return failed === 1
    ? {
        title: t("The session did not end"),
        description: t("{reason}. It keeps running outside any tab, and opens as a tab again within a few seconds.", {
          reason: why,
        }),
      }
    : {
        title: t("{count} sessions did not end", { count: failed }),
        description: t("{reason}. They keep running outside any tab, and open as tabs again within a few seconds.", {
          reason: why,
        }),
      };
}

/**
 * Closing a space's last tab closes the space, as herdr-app's `space.close` asks: "Close space?", naming its tabs and
 * terminals, and Close ends them. Closing a tab of several panes ends all of their programs, as in herdr-app and Ghostty. It asks once first only as
 * confirm-close-surface says (while one of them runs a program, by default). A pane borrowed from another machine is
 * only let go: its terminal keeps running there, and the question says so. The tab leaves as Close is chosen, not a
 * round trip or a kill escalation later (#1271); an End that fails is reported in a toast, the one surface left once
 * the tab is gone.
 */
export function CloseTabDialog({
  connection,
  views,
  terminals,
  tab,
  space,
  tabs = 1,
  onClosed,
  onDone,
  onKept,
}: CloseTabDialogProps) {
  const tr = useT();
  const toasts = useToastManager();
  // Asked with focus on the page body (a terminal whose renderer had not started yet), or from an element gone by now,
  // the question gives focus to the focused pane's terminal, as the session's own question does.
  const [opener] = useState(() => document.activeElement);
  const backTo = (): HTMLElement | true =>
    opener instanceof HTMLElement && opener !== document.body && opener.isConnected ? true : (terminalInput() ?? true);
  const shown = new Set(endedWith(tab));
  const lent = tab.panes.filter((pane) => borrowed(tab, pane)).length;
  const kept =
    lent === 0
      ? null
      : lent === 1
        ? tr("The terminal of another machine keeps running there.")
        : tr("Terminals of another machine keep running there.");
  const live = useShown(
    terminals.filter((terminal) => shown.has(terminal.address) && terminal.state === "live"),
    titleAndProgram,
  );
  const count = live.length;
  const asks = asksBeforeClosing(single(useTerminalConfig(), "confirm-close-surface"), live);
  const quiet = space === undefined && !asks;
  const end = (): void => {
    const calls = sessionCalls(connection);
    // Kept in local storage until each End settles, so a page closed before the tab's Ends leave it has the next page
    // finish them (#1278): the tab is gone at once, and its sessions must not be adopted back as a new one.
    const ends = routedPendingEnds({ core: connection.hello.core.id, machines: views });
    const ending = Promise.allSettled(
      live.map((terminal) =>
        recordedEnd(
          ends,
          { address: terminal.address, pid: terminal.pid ?? null, created: terminal.created_ms, at: Date.now() },
          calls,
        ).catch((cause: unknown) => {
          onKept(terminal.address);
          throw cause;
        }),
      ),
    );
    onClosed();
    onDone();
    const report = async (): Promise<void> => {
      const outcomes = await ending;
      const failures = outcomes.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason] : []));
      if (failures.length === 0) return;
      const [first] = failures;
      toasts.add({ type: "error", ...endsFailed(failures.length, first) });
    };
    void report();
  };
  const endedQuietly = useRef(false);
  useEffect(() => {
    if (count === 0 && space === undefined) {
      onClosed();
      onDone();
      return;
    }
    if (!quiet || endedQuietly.current) return;
    endedQuietly.current = true;
    end();
  });
  if ((count === 0 && space === undefined) || quiet) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onDone();
      }}
      finalFocus={backTo}
      title={
        space !== undefined
          ? tr("Close space?")
          : tabs > 1
            ? tr("Close {count} tabs?", { count: tabs })
            : tr("Close this tab?")
      }
      description={
        space !== undefined
          ? tr("{name} — {tabs}, {terminals}", {
              name: space.name,
              tabs: countedTabs(1),
              terminals: countedTerminals(shown.size),
            })
          : (() => {
              const ending =
                count === 1 ? tr("The running program will end.") : tr("Its {count} sessions will end.", { count });
              return kept === null ? ending : `${ending} ${kept}`;
            })()
      }
      actions={
        <>
          <Button variant="ghost" onClick={onDone}>
            {tr("Cancel")}
          </Button>
          <Button variant="destructive" onClick={end}>
            {tr("Close")}
          </Button>
        </>
      }
    />
  );
}
