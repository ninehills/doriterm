import { base64urlDecode } from "@doriface/crypto";
import type { HcConnection } from "@doriface/client";
import { Button, Dialog, Notice, useT } from "@doriface/ui";
import { useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useState } from "react";
import { connectionStore, useMeshMembers } from "../connection/store.ts";
import { runsInstalled } from "../device/install.ts";
import { forgetMembership } from "../mesh/membership-lifecycle.ts";
import { showMachine, useBrowserMembership, useHeldMeshes } from "../mesh/membership-state.ts";
import { leaveMembership } from "../mesh/roster-refresh.ts";
import { useMesh } from "../mesh/use-mesh.ts";
import { useMeshRevoke } from "../mesh/use-mesh-revoke.ts";
import { fingerprintOf } from "../pair/fragment.ts";
import { RestoreSetting } from "../restore/restore-setting.tsx";
import { forgetStorageMark } from "../storage/storage-mark.ts";
import { useNow } from "../workspace/use-now.ts";
import { BrowserMemberList, RevokeCommand } from "./browser-members.tsx";
import { MeshDevice, MeshMachineList, sortedMachines } from "./mesh-device.tsx";
import { MeshPicker } from "./mesh-picker.tsx";

export function RemovedMembership() {
  const tr = useT();
  const { replacedAt } = useBrowserMembership();
  const [error, setError] = useState<string>();
  const again = async (): Promise<void> => {
    try {
      await forgetMembership();
      window.location.assign("/join");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  return (
    <div className="flex flex-col gap-4 p-6">
      <Notice
        title={
          replacedAt === undefined
            ? tr("This browser was removed from the mesh")
            : tr("This device was replaced by a restore")
        }
      >
        {replacedAt === undefined ? null : (
          <p>
            {tr("Readmitted at")}{" "}
            <time dateTime={new Date(replacedAt).toISOString()}>{new Date(replacedAt).toLocaleString()}</time>.
          </p>
        )}
        {tr("Join again with an invite to make a new browser identity.")}
      </Notice>
      {error === undefined ? null : (
        <Notice tone="error" title={tr("Could not clear this identity")}>
          {error}
        </Notice>
      )}
      <Button onClick={() => void again()}>{tr("Join again")}</Button>
    </div>
  );
}

export function LeaveMeshDialog({ open, close }: { readonly open: boolean; readonly close: () => void }) {
  const tr = useT();
  const mesh = useBrowserMembership();
  const othersStay = useHeldMeshes().length > 1;
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  const leave = async (local: boolean): Promise<void> => {
    setBusy(true);
    setFailure(undefined);
    try {
      if (local) await forgetMembership();
      else await leaveMembership();
      if (!othersStay) await forgetStorageMark();
      window.location.assign(othersStay ? "/settings#machines" : "/join");
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={tr("Leave this mesh")}
      description={tr("Remove this browser's membership and delete its keys from this device.")}
      actions={
        <>
          <Button variant="ghost" onClick={close}>
            {tr("Cancel")}
          </Button>
          <Button loading={busy} onClick={() => void leave(false)}>
            {tr("Leave this mesh")}
          </Button>
        </>
      }
    >
      {failure === undefined ? null : (
        <div className="flex flex-col gap-3">
          <Notice title={tr("Could not reach the mesh")} tone="warning">
            {failure}
          </Notice>
          <p className="text-prose text-muted-foreground">
            {tr("The mesh still lists this browser until a member removes it.")}
          </p>
          <RevokeCommand name={mesh.self?.name ?? "browser"} />
          <Button onClick={() => void leave(true)}>{tr("Forget this mesh here")}</Button>
        </div>
      )}
    </Dialog>
  );
}

export function MembershipDeviceSection() {
  const mesh = useBrowserMembership();
  const entries = useMeshMembers();
  const [leaving, setLeaving] = useState(false);
  if (mesh.phase === "removed") return <RemovedMembership />;
  if (mesh.self === undefined) return null;
  return (
    <>
      <MeshPicker />
      <MeshDevice
        name={mesh.self.name}
        mesh={mesh.mesh}
        fingerprint={fingerprintOf(base64urlDecode(mesh.self.signPub))}
        installed={runsInstalled()}
        online={entries.filter((entry) => entry.state.phase === "open").length}
        onLeave={() => setLeaving(true)}
      />
      <LeaveMeshDialog open={leaving} close={() => setLeaving(false)} />
    </>
  );
}

export function MembershipMachines({ onAdd }: { readonly onAdd?: (() => void) | undefined }) {
  const tr = useT();
  const mesh = useBrowserMembership();
  const entries = useMeshMembers();
  const navigate = useNavigate();
  const observer = sortedMachines(entries).find((entry) => entry.state.phase === "open");
  return (
    <div className="flex flex-col gap-6">
      <MeshMachineList
        entries={entries}
        ownComputer={undefined}
        retry={(hostId) => connectionStore.retry(hostId)}
        openMember={(hostId) => {
          void showMachine(hostId);
          void navigate({ to: "/" });
        }}
      />
      {onAdd === undefined ? null : (
        <div>
          <Button onClick={onAdd}>
            <Plus aria-hidden />
            {tr("Connect a device")}
          </Button>
        </div>
      )}
      <RestoreSetting />
      {observer?.state.phase === "open" ? (
        <ObservedBrowserMembers
          key={observer.target.hostId}
          connection={observer.state.connection}
          observer={observer.target.hostName}
        />
      ) : (
        <BrowserMemberList
          clients={mesh.clients}
          self={mesh.self?.signPub}
          observer={undefined}
          observations={undefined}
          readmissions={mesh.readmissions}
          now={Date.now()}
        />
      )}
    </div>
  );
}

function ObservedBrowserMembers({
  connection,
  observer,
}: {
  readonly connection: HcConnection;
  readonly observer: string;
}) {
  const mesh = useBrowserMembership();
  const { read, refresh } = useMesh(connection);
  const revoke = useMeshRevoke();
  const now = useNow();
  return (
    <BrowserMemberList
      clients={mesh.clients}
      self={mesh.self?.signPub}
      observer={observer}
      observations={read.phase === "ready" ? read.status.members : undefined}
      readmissions={mesh.readmissions}
      now={now}
      meshRevoke={revoke}
      onRevoked={refresh}
    />
  );
}
