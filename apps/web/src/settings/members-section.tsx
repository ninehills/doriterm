import { Button, Notice, SettingRow, TechnicalDetails, cn, useT } from "@doriface/ui";
import { Monitor, Server } from "lucide-react";
import type { ReactNode } from "react";
import type { MemberEntry } from "../connection/mesh-connections.ts";
import { connectionStore, useConnectionSettings, useMeshMembers } from "../connection/store.ts";
import { showMachine } from "../mesh/membership-state.ts";
import { RetryButton } from "../workspace/retry-button.tsx";

const WORDS: Readonly<Record<MemberEntry["state"]["phase"], string>> = {
  open: "Connected",
  connecting: "Connecting",
  unconfigured: "Not set up",
  "host-failed": "Did not start",
  failed: "Offline",
};

const PROBLEMS = new Set(["failed", "host-failed"]);

export interface MembersSummary {
  readonly listed: boolean;
  readonly total: number;
  readonly open: number;
}

export function summarizeMembers(entries: readonly MemberEntry[]): MembersSummary {
  return {
    listed: entries.length >= 2,
    total: entries.length,
    open: entries.filter((entry) => entry.state.phase === "open").length,
  };
}

export function rowAction(entry: MemberEntry, selectedHostId: string): "retry" | "switch" | null {
  if (PROBLEMS.has(entry.state.phase)) return "retry";
  return entry.target.hostId === selectedHostId ? null : "switch";
}

function title(icon: ReactNode, name: string) {
  return (
    <span className="flex min-w-0 items-center gap-2 [&_svg:not([data-slot=spinner])]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
      {icon}
      <span title={name} className="truncate">
        {name}
      </span>
    </span>
  );
}

function stateLine(entry: MemberEntry, tr: ReturnType<typeof useT>): ReactNode {
  const { state } = entry;
  const problem = PROBLEMS.has(state.phase);
  return (
    <>
      <span className={cn(problem && "text-status-blocked-text")}>{tr(WORDS[state.phase])}</span>
      {state.phase === "failed" ? (
        <TechnicalDetails details={state.error.message} label={entry.target.hostName || entry.target.hostId} />
      ) : null}
      {state.phase === "host-failed" ? (
        <TechnicalDetails details={state.failure.details} label={entry.target.hostName || entry.target.hostId} />
      ) : null}
    </>
  );
}

/** The connection rows, apart from the screen that decides to show them, so a two-machine list can be rendered (#1170). */
export function MemberConnections({
  members,
  selectedHostId,
}: {
  readonly members: readonly MemberEntry[];
  readonly selectedHostId: string;
}) {
  const tr = useT();
  return (
    // Named so a screen reader can tell this list from the Machines list under it (#1170).
    <ul aria-label={tr("Connections")} className="flex flex-col divide-y divide-border">
      {members.map((entry) => {
        const action = rowAction(entry, selectedHostId);
        return (
          <li key={entry.target.hostId}>
            <SettingRow
              className="border-b-0"
              inline
              title={title(
                entry.target.hostId === selectedHostId ? <Monitor aria-hidden /> : <Server aria-hidden />,
                entry.target.hostName === "" ? entry.target.hostId : entry.target.hostName,
              )}
              description={stateLine(entry, tr)}
              control={
                action === "retry" ? (
                  <RetryButton
                    onRetry={async () => {
                      connectionStore.retry(entry.target.hostId);
                    }}
                  />
                ) : action === null ? null : (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      void showMachine(entry.target.hostId);
                    }}
                  >
                    {tr("Switch to this machine")}
                  </Button>
                )
              }
            />
          </li>
        );
      })}
    </ul>
  );
}

/** Every machine this app holds its own connection to, each with that connection's own state. */
export function MembersSection() {
  const tr = useT();
  const members = useMeshMembers();
  const selectedHostId = useConnectionSettings().hostId;
  const summary = summarizeMembers(members);
  if (!summary.listed) return null;
  return (
    <div className="flex flex-col gap-3">
      <MemberConnections members={members} selectedHostId={selectedHostId} />
      {summary.open === summary.total ? null : (
        <Notice tone="info" title={tr("One machine down is one machine down")}>
          {tr("Each machine has its own connection, so the others stay usable while one is away.")}
        </Notice>
      )}
    </div>
  );
}
