import { Badge, SegmentedControl, useT } from "@doriface/ui";
import { use, useCallback, useMemo, useState } from "react";
import { useConnection } from "../connection/store.ts";
import { DisconnectMachineDialog } from "../mesh/disconnect-machine.tsx";
import { useMeshRevoke } from "../mesh/use-mesh-revoke.ts";
import { findMeshMember, useMeshStatus } from "../mesh/use-mesh-uplink.ts";
import { RevokeDeviceDialog, usePairedDevices } from "../settings/use-paired-devices.tsx";
import { guardedLocalStorage } from "../storage/guarded.ts";
import { useHostInfoOf } from "../workspace/host-facts.ts";
import { useSpaceSelection } from "../workspace/space-selection.ts";
import { useMachinesContext } from "../workspace/use-machines.ts";
import { useNow } from "../workspace/use-now.ts";
import { LiveTerminalsContext } from "../workspace/use-shown.ts";
import { DevicesMap } from "./devices-map.tsx";
import { deviceRows, machineRows, type MachineRow, type MachineTransportInfo, STATE_LABEL } from "./devices-model.ts";
import { CHIP, HubHeader, Row, Section } from "./hub-rows.tsx";
import { machineCounts } from "./machine-counts.ts";
import { MachineRowActions } from "./machine-row-actions.tsx";
import { MACHINE_TONE } from "./machine-tone.ts";
import { machineIcon } from "./map-detail.tsx";
import { PairedSection } from "./paired-section.tsx";
import { useMachineCounts } from "./use-machine-counts.ts";

type HubView = "map" | "list";

const VIEW_KEY = "doriterm.devices.view";

/** The hub's two ways to list devices. */
export const HUB_VIEWS = [
  { value: "map", label: "Map" },
  { value: "list", label: "List" },
] as const;

/** The view this device last chose; the map until it chose the list. */
function useHubView(): readonly [HubView, (view: HubView) => void] {
  const [view, setView] = useState<HubView>(() =>
    guardedLocalStorage().getItem(VIEW_KEY) === "list" ? "list" : "map",
  );
  return [
    view,
    (next) => {
      guardedLocalStorage().setItem(VIEW_KEY, next);
      setView(next);
    },
  ];
}

/**
 * Every machine this window can show and every phone or browser paired to this computer (#3091): as a map of how this
 * device reaches each of them (#3273) or as rows, one each with its state and one action. It is the `devices` panel of
 * the layout document, so it shows as a tab on every device and an agent opens it with `dt.devices.show()`.
 */
export function DevicesHub({ heading = true }: { readonly heading?: boolean }) {
  const t = useT();
  const machines = useMachinesContext();
  const { spaces } = useSpaceSelection();
  const live = use(LiveTerminalsContext);
  const now = useNow(60_000);
  const paired = usePairedDevices();
  const [view, setView] = useHubView();
  const revoke = useMeshRevoke();
  const [leaving, setLeaving] = useState<MachineRow | null>(null);
  const counted = useMemo(
    () => machineCounts(spaces, (address) => live?.get(address)?.state === "live"),
    [spaces, live],
  );
  const counts = useMachineCounts(machines.entries, counted);
  const connectionState = useConnection();
  const meshStatus = useMeshStatus(connectionState.phase === "open" ? connectionState.connection : null);
  const hostOf = useHostInfoOf();
  const transportOf = useCallback(
    (machine: string | null, memberId: string | undefined): MachineTransportInfo | undefined => {
      if (machine === null) {
        if (connectionState.phase !== "open") return undefined;
        if (connectionState.path === "loopback") return { transport: "local" };
        if (connectionState.path === "direct") {
          return { transport: connectionState.directKind ?? "lan", rttMs: connectionState.directRttMs };
        }
        return { transport: "relay" };
      }
      const member = findMeshMember(meshStatus, machine, memberId);
      if (member?.transport === undefined) return undefined;
      return { transport: member.transport, rttMs: member.directRttMs };
    },
    [connectionState, meshStatus],
  );
  const rows = useMemo(
    () => machineRows(machines.entries, machines.views, counts, now, hostOf, transportOf),
    [machines, counts, now, hostOf, transportOf, t],
  );
  const devices = useMemo(
    () => (paired.view.kind === "listed" ? deviceRows(paired.view.devices, now) : []),
    [paired.view, now, t],
  );
  const viewOptions = useMemo(() => HUB_VIEWS.map((option) => ({ value: option.value, label: t(option.label) })), [t]);
  const listed = paired.view.kind === "listed" ? paired.view.devices : [];
  return (
    <section
      aria-label={t("Devices")}
      className="@container/hub flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-card"
      data-slot="devices-hub"
    >
      <div className="flex w-full flex-col gap-6 px-4 pt-6 pb-8 @xl/hub:px-8">
        <HubHeader
          heading={heading}
          onPair={() => machines.openConnect("phone")}
          onAdd={() => machines.openConnect("computer")}
        />
        <SegmentedControl
          label={t("Show devices as")}
          options={viewOptions}
          value={view}
          onValueChange={setView}
          className="self-start"
        />
        {view === "map" ? (
          <DevicesMap
            machines={rows}
            devices={devices}
            stored={(id) => listed.find((device) => device.id === id) ?? null}
            actions={{
              addMachine: () => machines.openConnect("computer"),
              revoke: (device) => paired.ask(device),
              disconnect: revoke === null ? null : setLeaving,
            }}
          />
        ) : (
          <>
            <Section title={t("Machines")} count={rows.length}>
              {rows.map((row) => (
                <Row
                  key={row.id}
                  icon={machineIcon(row)}
                  name={row.name}
                  subline={row.subline}
                  detail={row.detail}
                  chip={
                    <Badge tone={MACHINE_TONE[row.state]} className={CHIP}>
                      {t(STATE_LABEL[row.state])}
                    </Badge>
                  }
                  details={row.problem?.details ?? null}
                  action={<MachineRowActions row={row} revoke={revoke} onDisconnect={setLeaving} />}
                />
              ))}
            </Section>
            <PairedSection paired={paired} devices={devices} />
          </>
        )}
      </div>
      <RevokeDeviceDialog paired={paired} />
      {revoke === null ? null : (
        <DisconnectMachineDialog
          name={leaving?.name ?? null}
          member={leaving?.member}
          revoke={revoke}
          onClose={() => setLeaving(null)}
          onDone={() => machines.refresh()}
        />
      )}
    </section>
  );
}
