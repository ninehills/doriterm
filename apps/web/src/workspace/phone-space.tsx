import type { HcConnection } from "@doriface/client";
import { Button, EmptyState, ScrollArea, useT } from "@doriface/ui";
import { ChevronLeft, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";
import type { ListedSpace, Session } from "./model.ts";
import { useShown } from "./use-shown.ts";
import type { PhoneSection } from "./phone-route.ts";
import { spaceSummary, spaceTabRows } from "./phone-space-rows.ts";
import { TabMap } from "./phone-tab-map.tsx";
import { keepPanes, shapePanes, type TabShape } from "./tab-shape.ts";
import { usePaneTails } from "./use-pane-tails.ts";
import { QuietBusy } from "../terminal/quiet-busy.tsx";
import { TerminalsLoadError } from "./terminals-load-error.tsx";
import { ConnectionLine } from "./reconnect-status.tsx";
import { PhoneModeBar } from "../loomr/loomr-mode-switch.tsx";
import { useSpaceClosing } from "./space-close-context.ts";
import { PushedScreen } from "./pushed-screen.tsx";
import { useNow } from "./use-now.ts";
import { useKeptScroll } from "./kept-scroll.ts";
import { NotNowLine, notNowText } from "./not-now-line.tsx";

export interface PhoneSpaceProps {
  /** The connection the panes' last lines are read on. */
  readonly connection: HcConnection;
  readonly space: ListedSpace;
  readonly terminals: readonly Session[];
  /** This machine's name, for a space on this machine. */
  readonly host: string;
  readonly onOpen: (address: string) => void;
  /** Opens a pane that shows no terminal, by its tab's key and its id. */
  readonly onOpenPanel: (tab: string, pane: string) => void;
  /** Starts a terminal as a new tab of this space and opens it. */
  readonly onNew: () => void;
}

const FROM_BACK: Readonly<Record<PhoneSection, string>> = {
  agents: "Back to agents",
  spaces: "Back to spaces",
  devices: "Back to devices",
  sessions: "Back to sessions",
};

/** A space's tabs with their laid-out panes, the ended ones left out: what its Terminals view draws, one map each. */
function liveMaps(space: ListedSpace, live: ReadonlyMap<string, Session>): readonly { at: number; shape: TabShape }[] {
  return space.tabPanes.flatMap((panes, at) => {
    const laid: TabShape | null =
      space.tabShapes?.[at] ??
      (panes.length === 1
        ? { kind: "pane", address: panes[0] ?? "" }
        : {
            kind: "split",
            axis: "row",
            parts: panes.map((address) => ({ share: 1, shape: { kind: "pane", address } })),
          });
    const shape = laid === null ? null : keepPanes(laid, (address) => live.has(address));
    return shape === null ? [] : [{ at, shape }];
  });
}

const liveOf = (terminals: readonly Session[]): ReadonlyMap<string, Session> =>
  new Map(terminals.filter((each) => each.state === "live").map((each) => [each.address, each]));

/** The line under a space's title: its machine, its running tabs and how many need you. */
export function useSpaceLine(space: ListedSpace, terminals: readonly Session[], host: string): string {
  useT();
  const now = useNow();
  const shown = useShown(terminals);
  return spaceSummary(space.machine ?? host, liveMaps(space, liveOf(shown)).length, spaceTabRows(space, shown, now));
}

/**
 * A space's Terminals view on a phone: its running tabs, one map each (#1387). Its nav bar, with New tab as its + (audit
 * F6), and the switch to Files and Changes are the space screen's (phone-space-screen.tsx).
 */
export function PhoneSpace(props: PhoneSpaceProps) {
  const t = useT();
  const { connection, space, terminals, onOpen, onOpenPanel, onNew } = props;
  const closing = useSpaceClosing();
  const shownTerminals = useShown(terminals);
  const live = liveOf(shownTerminals);
  // Each tab as its layout lays it out, its ended panes left out; a tab read without its layout lays its panes in a row.
  const maps = liveMaps(space, live);
  const tails = usePaneTails(
    connection,
    maps.flatMap(({ shape }) => shapePanes(shape).flatMap((address) => live.get(address) ?? [])),
  );
  // A space whose layout takes no edits (its machine is offline) can take no new tab and no close: both wait, disabled,
  // with why, and come back by themselves (#2455).
  const waiting = closing.refusal(space.id);
  // Back from a terminal opened here mounts this screen anew: its tabs come back where they were (#1553).
  const tabsViewport = useKeptScroll(`space:${space.id}`, maps.length > 0);
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-sidebar">
      {maps.length === 0 ? (
        <EmptyState
          className="my-auto"
          icon={<SquareTerminal aria-hidden />}
          title={t("Nothing is running in {name}", { name: space.name })}
          description={
            waiting === null
              ? t("Its last tab ended. Start a shell or an agent here, or close the space.")
              : notNowText(
                  waiting,
                  t("New tab here and Close space come back by themselves once the machine can take them."),
                )
          }
          actions={
            <>
              <Button variant="primary" disabled={waiting !== null} onClick={onNew}>
                {t("New tab here")}
              </Button>
              <Button disabled={waiting !== null} onClick={() => closing.ask(space.id)}>
                {t("Close space")}
              </Button>
            </>
          }
        />
      ) : (
        <>
          <ScrollArea slot="space-tabs" className="flex-1" viewportRef={tabsViewport}>
            <section aria-label={t("Tabs")} className="flex flex-col gap-3 px-4 pt-3 pb-3">
              {maps.map(({ at, shape }) => (
                <TabMap
                  key={at}
                  name={space.tabNames[at] ?? ""}
                  shape={shape}
                  pinned={space.tabPins[at] === true}
                  live={live}
                  tails={tails}
                  onOpen={onOpen}
                  onOpenPanel={(pane) => onOpenPanel(space.tabKeys?.[at] ?? "", pane)}
                />
              ))}
            </section>
          </ScrollArea>
          {waiting === null ? null : (
            <div className="shrink-0 px-4 pt-2 pb-3">
              <NotNowLine action={t("New tab")} why={waiting} />
            </div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * A space the address names before the spaces are read (a cold open of `?s=`): its screen, saying what it waits for, or,
 * when the terminals could not be listed, why, with Try again (as the list says it).
 */
export function PhoneSpaceLoading(props: {
  readonly error: string | null;
  readonly onRetry: () => void;
  readonly from: PhoneSection;
  readonly onBack: () => void;
}) {
  const t = useT();
  return (
    <SpaceFrame
      arrive={false}
      from={props.from}
      onBack={props.onBack}
      title={<h1 className="sr-only">{t("Space")}</h1>}
    >
      {props.error === null ? (
        <QuietBusy label={t("Loading the space")} text={t("Loading the space…")} className="h-full" />
      ) : (
        <TerminalsLoadError cause={props.error} onRetry={props.onRetry} />
      )}
    </SpaceFrame>
  );
}

/** A space's screen before the space is read: Back to the list and the content as the page's main landmark. */
function SpaceFrame(props: {
  readonly arrive: boolean;
  readonly from: PhoneSection;
  readonly onBack: () => void;
  readonly title: ReactNode;
  readonly children: ReactNode;
}) {
  const t = useT();
  return (
    <PushedScreen arrive={props.arrive} onBack={props.onBack} className="bg-sidebar">
      <header
        data-titlebar
        data-phone-top
        className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-sidebar pt-(--safe-top) pr-2.5 pl-[var(--titlebar-inset-start,0.375rem)]"
      >
        <PhoneModeBar />
        <Button
          variant="ghost"
          aria-label={t(FROM_BACK[props.from])}
          className="size-(--control) px-0 text-foreground"
          onClick={props.onBack}
        >
          <ChevronLeft aria-hidden />
        </Button>
        <div className="flex min-w-0 flex-1 flex-col py-1">{props.title}</div>
      </header>
      <ConnectionLine />
      <main className="flex min-h-0 flex-1 flex-col">{props.children}</main>
    </PushedScreen>
  );
}
