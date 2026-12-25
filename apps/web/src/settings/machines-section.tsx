import { useMachineName } from "../connection/attached-name.ts";
import { MachinesListError } from "../workspace/machines-list-error.tsx";
import type { HcConnection } from "@doriface/client";
import type { DirectTransport, MachineView, Terminal } from "@doriface/protocol";
import { Button, Notice, SettingRow, cn, useT } from "@doriface/ui";
import { Monitor, Plus, Server } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useConnection, useConnectionSettings } from "../connection/store.ts";
import { desktopBridge } from "../desktop/bridge.ts";
import { DisconnectMachineButton } from "../mesh/disconnect-machine.tsx";
import { meshLineHostId } from "../mesh/groups.ts";
import { useBrowserMembership } from "../mesh/membership-state.ts";
import { useMeshRevoke } from "../mesh/use-mesh-revoke.ts";
import { findMeshMember, useMeshStatus } from "../mesh/use-mesh-uplink.ts";
import { ConnectDeviceSheet } from "../workspace/connect-device-dialog.tsx";
import { machineCause } from "../roster/machine-cause.ts";
import { useMachines } from "../roster/use-machines.ts";
import { formatAge } from "../workspace/model.ts";
import { removable } from "../workspace/machine-removal.ts";
import { RemoveMachineButton } from "../workspace/remove-machine.tsx";
import { RetryButton } from "../workspace/retry-button.tsx";
import { useMachineOrder } from "../workspace/use-machine-order.ts";
import { useNow } from "../workspace/use-now.ts";
import { AgentSkill, type SkillParts } from "./agent-skill-line.tsx";
import { MembershipMachines } from "./membership-device.tsx";
import { directTransportLabel, formatTransportWithRtt, transportShortLabel } from "./session-path.ts";
import { AGENT_SKILL_ROW } from "./setting-rows.ts";
import { useHostRoundTrip } from "./use-host-round-trip.ts";

const NO_TERMINALS: readonly Terminal[] = [];

const STATE_WORDS: Readonly<Record<string, string>> = {
  connected: "Connected",
  reconnecting: "Reconnecting",
  connecting: "Connecting",
  needs_login: "Needs a login",
  unreachable: "Offline",
};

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

function lastSeen(view: MachineView, now: number, tr: ReturnType<typeof useT>): string | undefined {
  if (view.state === "connected" || view.since_ms === undefined || view.since_ms === null) return undefined;
  const age = formatAge(view.since_ms, now);
  return age === "<1m" ? tr("Last seen just now") : tr("Last seen {age} ago", { age });
}

/** States that need the person: they get the attention hue and Try again; connecting is a routine redial. */
const PROBLEMS = new Set(["unreachable", "needs_login"]);

export interface AddedMachineProps {
  readonly view: MachineView;
  readonly now: number;
  readonly onRetry: () => Promise<void>;
  /** Removes it; offered for a machine added by hand, never a mesh member (#2456). */
  readonly onRemove: (machine: string) => Promise<void>;
  /** Optional signed mesh revoke button for mesh members shown directly in the unified Machines list. */
  readonly disconnectControl?: ReactNode;
  /** Active peer transport from `doriface-mesh` when reported. */
  readonly transport?: DirectTransport | undefined;
  /** Measured direct RTT in ms from `doriface-mesh` when reported. */
  readonly directRttMs?: number | undefined;
  /** Its agent skill line and Install or Update, while it is connected. */
  readonly skill?: SkillParts;
}

export function AddedMachine({
  view,
  now,
  onRetry,
  onRemove,
  disconnectControl,
  transport,
  directRttMs,
  skill,
}: AddedMachineProps) {
  const tr = useT();
  const cause = machineCause(view);
  const seen = lastSeen(view, now, tr);
  const word = tr(STATE_WORDS[view.state] ?? "Not connected");
  const problem = PROBLEMS.has(view.state);
  const retry = problem && cause?.retryless !== true;
  const remove = removable(view);
  const transportText =
    view.state === "connected" && transport !== undefined
      ? formatTransportWithRtt(directTransportLabel(transport), directRttMs)
      : undefined;
  const hasControls = retry || remove || Boolean(skill?.action) || Boolean(disconnectControl);
  return (
    <li>
      <SettingRow
        className="border-b-0"
        title={title(<Server aria-hidden />, view.name)}
        description={
          <>
            <span className={cn(problem && "text-status-blocked-text")}>{word}</span>
            {transportText === undefined ? null : ` · ${transportText}`}
            {seen === undefined ? null : ` · ${seen}`}
            {cause === undefined ? null : <span className="block">{cause.detail}</span>}
            {skill?.line}
          </>
        }
        control={
          hasControls ? (
            <span className="flex flex-wrap justify-end gap-2">
              {skill?.action}
              {retry ? <RetryButton onRetry={onRetry} /> : null}
              {remove ? <RemoveMachineButton name={view.name} onRemove={onRemove} /> : disconnectControl}
            </span>
          ) : null
        }
      />
    </li>
  );
}

function MachineRows({ connection, onAdd }: { readonly connection: HcConnection; readonly onAdd: () => void }) {
  const tr = useT();
  const state = useConnection();
  const attachedName = useMachineName(connection);
  const settings = useConnectionSettings();
  const ownComputer = desktopBridge() !== null && settings.mode === "loopback";
  const { views, retry, remove, listError, entries } = useMachines(connection, NO_TERMINALS);
  const arranged = useMachineOrder(connection, entries).entries;
  const meshStatus = useMeshStatus(connection);
  const revoke = useMeshRevoke();
  const roundTrip = useHostRoundTrip(ownComputer ? null : connection);
  const now = useNow();
  const hostPathText =
    state.phase === "open"
      ? formatTransportWithRtt(
          transportShortLabel(state.path, state.directKind),
          state.path === "direct" ? (state.directRttMs ?? roundTrip) : roundTrip,
        )
      : tr("Relay");
  return (
    <div className="flex flex-col gap-3">
      <ul aria-label={tr("Machines")} className="flex flex-col divide-y divide-border">
        {arranged.map((entry) => {
          // The machine the page reaches is one row among the others, in the person's order (#2531).
          const view = views.find((each) => each.id === entry.core);
          if (!entry.local && view !== undefined) {
            const machineName = view.name;
            const member = findMeshMember(meshStatus, machineName, meshLineHostId(view));
            const disconnectControl =
              !removable(view) && revoke !== null && member !== undefined ? (
                <DisconnectMachineButton name={machineName} revoke={revoke} onDone={() => undefined} />
              ) : null;
            return (
              <AgentSkill
                key={entry.id}
                connection={view.state === "connected" ? connection : null}
                machine={machineName}
                name={machineName}
              >
                {(skill) => (
                  <AddedMachine
                    view={view}
                    now={now}
                    onRetry={() => retry(machineName)}
                    onRemove={remove}
                    disconnectControl={disconnectControl}
                    transport={member?.transport}
                    directRttMs={member?.directRttMs}
                    skill={skill}
                  />
                )}
              </AgentSkill>
            );
          }
          return (
            <AgentSkill key={entry.id} connection={connection} machine={undefined} name={attachedName}>
              {(skill) => (
                <li>
                  <SettingRow
                    id={AGENT_SKILL_ROW}
                    className="border-b-0"
                    title={title(ownComputer ? <Monitor aria-hidden /> : <Server aria-hidden />, attachedName)}
                    description={
                      <>
                        {ownComputer ? tr("This machine") : `${tr("Online")} · ${hostPathText}`}
                        {skill.line}
                      </>
                    }
                    control={skill.action}
                  />
                </li>
              )}
            </AgentSkill>
          );
        })}
      </ul>
      {listError === undefined ? null : <MachinesListError cause={listError} />}
      <div>
        <Button onClick={onAdd}>
          <Plus aria-hidden />
          {tr("Connect a device")}
        </Button>
      </div>
    </div>
  );
}

/** Every machine, in the person's order: its state, and when it was last seen and why when it is offline. */
export function MachinesSection() {
  const tr = useT();
  const state = useConnection();
  const mesh = useBrowserMembership();
  const [inviter, setInviter] = useState<HcConnection | null>(null);
  const connection = state.phase === "open" ? state.connection : null;
  const offerConnection = connection?.hello.core.id === inviter?.hello.core.id ? connection : inviter;
  return (
    <>
      {mesh.phase !== "empty" ? (
        <MembershipMachines onAdd={connection === null ? undefined : () => setInviter(connection)} />
      ) : connection === null ? (
        <Notice tone="info" title={tr("Not connected")}>
          {tr("Connect to your host to see its machines.")}
        </Notice>
      ) : (
        <MachineRows connection={connection} onAdd={() => setInviter(connection)} />
      )}
      {/* Accepting the invite can replace the machine list before the dialog reads the join receipt. */}
      {offerConnection !== null && mesh.phase !== "removed" ? (
        <ConnectDeviceSheet connection={offerConnection} onClose={() => setInviter(null)} />
      ) : null}
    </>
  );
}
