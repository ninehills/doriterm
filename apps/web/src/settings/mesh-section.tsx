import { useMachineName } from "../connection/attached-name.ts";
import type { HcConnection } from "@doriface/client";
import type { MeshStatus } from "@doriface/protocol";
import { Notice, SettingRow, Skeleton, useT } from "@doriface/ui";
import { type ReactNode, useSyncExternalStore } from "react";
import type { ConnectionSettings } from "../connection/settings.ts";
import { connectionStore, useConnection } from "../connection/store.ts";
import { ExpiredJoinRow, MeshBanners, PendingRow, RemovedRows } from "../mesh/attention.tsx";
import { disagreement, joinGroups, meshGroups } from "../mesh/groups.ts";
import { holderOf } from "../mesh/mesh-reader.ts";
import { MemberRow } from "../mesh/mesh-rows.tsx";
import { useMesh } from "../mesh/use-mesh.ts";
import { useMeshRevoke } from "../mesh/use-mesh-revoke.ts";
import { useNow } from "../workspace/use-now.ts";
import { BrowserMemberList } from "./browser-members.tsx";
import { MeshPicker } from "./mesh-picker.tsx";
import { sectionStackClass } from "./row-classes.ts";
import { Subgroup } from "./settings-layout.tsx";

interface MeshGroupProps {
  readonly id: string;
  readonly title: string;
  readonly count: number;
  readonly children: ReactNode;
}

function MeshGroup({ id, title, count, children }: MeshGroupProps) {
  if (count === 0) return null;
  return (
    <Subgroup
      id={`mesh-${id}`}
      data-mesh-group={id}
      className="flex items-baseline gap-2"
      title={
        <>
          {title}
          <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
        </>
      }
    >
      {children}
    </Subgroup>
  );
}

function namesIn(status: MeshStatus): (hostId: string) => string {
  const names = new Map<string, string>();
  for (const entry of [...status.members, ...status.revoked, ...status.pending]) {
    names.set(entry.hostId, entry.name ?? entry.hostId);
  }
  for (const removal of status.removed) names.set(removal.revokedKey.hostId, removal.revokedKey.name);
  return (hostId) => names.get(hostId) ?? hostId;
}

/** The part of the connection store the Mesh banners read: the settings, and the change they follow. */
export interface PairedHostStore {
  readonly settings: ConnectionSettings;
  subscribe(listener: () => void): () => void;
}

/**
 * The host this device is paired with over the relay, or undefined in loopback mode: the status document is checked
 * against it. Subscribed, so a change of mode or of the shown machine while Settings > Mesh is open reaches the
 * disagreement banner (#1132, #2023).
 */
export function usePairedHost(store: PairedHostStore = connectionStore): string | undefined {
  const settings = useSyncExternalStore(store.subscribe, () => store.settings);
  return settings.mode === "relay" ? settings.hostId : undefined;
}

export function MeshBody({
  connection,
  attentionOnly,
  deduplicateMachines = false,
}: {
  readonly connection: HcConnection;
  readonly attentionOnly: boolean;
  /** When true, omits the Online/Offline machine groups already rendered in the Machines card above. */
  readonly deduplicateMachines?: boolean;
}) {
  const tr = useT();
  // Above the early returns, so the hooks run in the same order whatever the mesh read's phase.
  const pairedHost = usePairedHost();
  const { read, answer, refresh } = useMesh(connection);
  const revoke = useMeshRevoke();
  const now = useNow();
  const host = useMachineName(connection);
  switch (read.phase) {
    case "loading":
      return <Skeleton className="h-16 rounded-md" />;
    case "failed":
      return (
        <Notice tone="error" title={tr("Could not read the mesh status")}>
          {read.message}
        </Notice>
      );
    case "unreadable":
      return (
        <Notice tone="warning" title={tr("This mesh status is from another version")}>
          {tr("Update doriface-host or this app. Until then, run doriface-host mesh status on the host.")}
        </Notice>
      );
    case "none": {
      const joins = joinGroups(read.requests, now);
      return (
        <div className={sectionStackClass}>
          <MeshGroup id="pending" title={tr("Waiting for approval")} count={joins.pending.length}>
            {joins.pending.map((request) => (
              <PendingRow
                key={request.join.nonce}
                join={request.join}
                holder={host}
                now={now}
                answered={request.answered}
                onAnswer={(verdict) => answer(request, verdict)}
              />
            ))}
          </MeshGroup>
          <SettingRow
            title={tr("No machine in this mesh yet")}
            description={tr(
              "{host} is in no mesh, so no other machine is reachable from it yet. On {host}, run doriface-host mesh pair to open an invite, then doriface-host mesh join with that link on the machine to connect.",
              { host },
            )}
            control={null}
          />
        </div>
      );
    }
    case "ready":
      break;
  }
  const { status, machines, requests, unread } = read;
  const nameOf = namesIn(status);
  const groups = meshGroups(status, requests, now);
  const self = nameOf(status.self);
  const showMachines = !attentionOnly && !deduplicateMachines;
  return (
    <div className={sectionStackClass}>
      <MeshBanners status={status} nameOf={nameOf} disagreement={disagreement(status, machines, pairedHost)} />
      {!attentionOnly ? (
        <p className="max-w-measure text-prose text-muted-foreground">
          {tr(
            "{self} reaches the other machines over encrypted direct links when available and falls back through its relay automatically. A machine row shows the active transport.",
            { self },
          )}
        </p>
      ) : null}
      <MeshGroup id="pending" title={tr("Waiting for approval")} count={groups.pending.length}>
        {groups.pending.map((request) => (
          <PendingRow
            key={request.join.nonce}
            join={request.join}
            holder={holderOf(request, status)}
            now={now}
            answered={request.answered}
            onAnswer={(verdict) => answer(request, verdict)}
          />
        ))}
      </MeshGroup>
      {unread.length === 0 ? null : (
        <p data-mesh-unread className="text-prose text-muted-foreground">
          {tr("Join requests on {hosts} could not be read; any waiting there are not shown.", {
            hosts: unread.join(", "),
          })}
        </p>
      )}
      {groups.removed.map((removal) => (
        <MeshGroup
          key={removal.revokedKey.hostId}
          id={`removed-${removal.revokedKey.hostId}`}
          title={tr("Removed by an undecidable revoke")}
          count={removal.members.length}
        >
          <RemovedRows removal={removal} />
        </MeshGroup>
      ))}
      {showMachines ? (
        <>
          <MeshGroup id="online" title={tr("Online")} count={groups.online.length}>
            {groups.online.map((member) => (
              <MemberRow
                key={member.hostId}
                member={member}
                nameOf={nameOf}
                now={now}
                revoke={revoke}
                onRevoked={refresh}
              />
            ))}
          </MeshGroup>
          <MeshGroup id="offline" title={tr("Offline")} count={groups.offline.length}>
            {groups.offline.map((member) => (
              <MemberRow
                key={member.hostId}
                member={member}
                nameOf={nameOf}
                now={now}
                revoke={revoke}
                onRevoked={refresh}
              />
            ))}
          </MeshGroup>
        </>
      ) : null}
      {!attentionOnly ? (
        <>
          {groups.clients.length === 0 ? null : (
            <BrowserMemberList
              clients={groups.clients.map((member) => ({ hostId: member.hostId, name: member.name ?? member.hostId }))}
              self={undefined}
              observer={self}
              observations={groups.clients}
              now={now}
              meshRevoke={revoke}
              onRevoked={refresh}
            />
          )}
          {groups.revokedCount === 0 ? null : (
            <p data-mesh-revoked className="text-prose text-muted-foreground tabular-nums">
              {groups.revokedCount === 1
                ? tr("1 removed machine")
                : tr("{count} removed machines", { count: groups.revokedCount })}
            </p>
          )}
        </>
      ) : null}
      <MeshGroup id="expired" title={tr("Expired join requests")} count={groups.expired.length}>
        {groups.expired.map((request) => (
          <ExpiredJoinRow key={request.join.nonce} join={request.join} holder={holderOf(request, status)} now={now} />
        ))}
      </MeshGroup>
    </div>
  );
}

/** Every machine in this host's mesh, with the joins that need the owner, from the host's advisory status document. */
export function MeshSection({
  attentionOnly = false,
  deduplicateMachines = false,
}: {
  readonly attentionOnly?: boolean;
  readonly deduplicateMachines?: boolean;
}) {
  return (
    <>
      <MeshPicker />
      <ShownMesh attentionOnly={attentionOnly} deduplicateMachines={deduplicateMachines} />
    </>
  );
}

function ShownMesh({
  attentionOnly,
  deduplicateMachines,
}: {
  readonly attentionOnly: boolean;
  readonly deduplicateMachines: boolean;
}) {
  const tr = useT();
  const state = useConnection();
  if (state.phase !== "open") {
    if (attentionOnly) return null;
    return (
      <SettingRow
        title={tr("Not connected")}
        description={tr(
          "This app is not connected to a host yet, so there is no mesh to show. Set the connection up under Connection.",
        )}
        control={null}
      />
    );
  }
  return (
    <MeshBody connection={state.connection} attentionOnly={attentionOnly} deduplicateMachines={deduplicateMachines} />
  );
}
