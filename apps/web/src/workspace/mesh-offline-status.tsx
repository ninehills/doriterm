import type { MeshUplink } from "@doriface/protocol";
import { Spinner, StatusBarItem, t, useT } from "@doriface/ui";
import { CloudOff } from "lucide-react";
import type { MeshRecovery } from "./mesh-recovery.ts";
import { formatAge } from "./model.ts";
import { RetryButton } from "./retry-button.tsx";

/**
 * The uplink to say in the bar, or null: only one that will not come back by itself (stopped, or a state this page
 * cannot read), which the app restarts and, failing that, the person must. A redialing uplink comes back on its own and
 * this page still reaches its host meanwhile, so it says nothing (#2033).
 */
export function useMeshOffline(uplink: MeshUplink | undefined): MeshUplink | null {
  if (uplink === undefined || uplink.state === "up" || uplink.state === "reconnecting") return null;
  return uplink;
}

export function meshOfflineDetail(uplink: MeshUplink, now: number): string {
  const age = formatAge(Date.parse(uplink.since), now);
  const head =
    uplink.reason === null
      ? t("This machine has had no link to the relay for {age}, so the other devices in your mesh see it offline.", {
          age,
        })
      : t(
          "This machine has had no link to the relay for {age} ({reason}), so the other devices in your mesh see it offline.",
          { age, reason: uplink.reason },
        );
  switch (uplink.state) {
    case "reconnecting":
      return t("{head} It keeps reconnecting.", { head });
    case "stopped":
    case "unknown":
    case "up":
      return t("{head} It will not reconnect by itself: quit and reopen Doriterm, or restart doriface-host.", { head });
  }
}

/**
 * Takes Connected's place while this machine's host is out of the mesh (#2378): this page reaches the host, but no other
 * device does, so Connected would say a state the mesh does not share.
 */
export function MeshOfflineStatus({
  uplink,
  recovery,
}: {
  readonly uplink: MeshUplink;
  readonly recovery: MeshRecovery;
}) {
  const tr = useT();
  const base = meshOfflineDetail(uplink, Date.now());
  const detail =
    recovery.failure === null
      ? base
      : tr("{detail} Restarting it failed: {failure}", { detail: base, failure: recovery.failure });
  const restarting = recovery.step === "restarting";
  return (
    <span
      role="status"
      data-mesh-offline={uplink.state}
      data-mesh-recovery={recovery.step}
      className="flex min-w-0 items-center gap-2"
      title={detail}
    >
      <StatusBarItem icon={restarting ? <Spinner /> : <CloudOff aria-hidden />}>
        <span className="text-foreground">
          {restarting ? tr("Mesh offline · restarting this computer's host") : tr("Mesh offline")}
        </span>
      </StatusBarItem>
      {recovery.step === "retry" ? <RetryButton size="sm" onRetry={recovery.retry} /> : null}
    </span>
  );
}
