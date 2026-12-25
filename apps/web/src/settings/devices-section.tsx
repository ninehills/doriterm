import { Button, SettingRow, TechnicalDetails, useT } from "@doriface/ui";
import { Laptop, Monitor, Server } from "lucide-react";
import type { ReactNode } from "react";
import { useMachineName } from "../connection/attached-name.ts";
import { hostFailure } from "../connection/host-failure.ts";
import { useConnection, useConnectionSettings, type ConnectionState } from "../connection/store.ts";
import { desktopBridge } from "../desktop/bridge.ts";
import { admissionText, useAdmission } from "../mesh/admission.ts";
import { useBrowserMembership } from "../mesh/membership-state.ts";
import { hostRouteOf } from "./host-route.ts";
import { MembershipDeviceSection } from "./membership-device.tsx";
import { PairDeviceOffer } from "./pair-device-offer.tsx";
import { deviceSummary, type PairedDevicesView } from "./paired-devices.ts";
import { linkFacts } from "./round-trip.ts";
import { sessionPathLabel } from "./session-path.ts";
import { measuredConnection, useHostRoundTrip } from "./use-host-round-trip.ts";
import { RevokeDeviceDialog, usePairedDevices } from "./use-paired-devices.tsx";

function describe(state: ConnectionState, tr: ReturnType<typeof useT>): ReactNode {
  switch (state.phase) {
    case "open":
      // A session being carried on is not connected: say why the host is not back, once a dial has said (#496).
      if (state.resuming === true)
        return state.resumeFailure === undefined ? tr("Reconnecting") : hostFailure(state.resumeFailure);
      return tr("Connected");
    case "connecting":
      // A redial keeps saying why the host is not back, as a session being carried on does (#496, #3084).
      return state.lastFailure === undefined ? tr("Connecting") : hostFailure(state.lastFailure);
    case "failed":
      return (
        <>
          {hostFailure(state.error)}
          {/* The transport's own words (a close code) only behind a disclosure, for a report (#477, #3439). */}
          <TechnicalDetails details={state.error.message} label={tr("the connection to this host")} />
        </>
      );
    case "host-failed":
      return state.failure.message;
    case "unconfigured":
      return tr("Not paired yet");
  }
}

function label(icon: ReactNode, text: string, prefix = "") {
  return (
    <span className="flex items-start gap-2 [&_svg:not([data-slot=spinner])]:size-4 [&_svg]:text-muted-foreground">
      {/* One line tall, so the icon centres on the text's first line however many lines the text takes. */}
      <span className="flex h-[1lh] shrink-0 items-center">{icon}</span>
      <span className="min-w-0">
        {prefix}
        {text}
      </span>
    </span>
  );
}

/** What the paired-devices row says above the list: why it is empty, or what revoking does. */
function devicesDescription(view: PairedDevicesView, tr: ReturnType<typeof useT>): string {
  switch (view.kind) {
    case "unsupported":
      return "";
    case "asking":
      return tr("Asking this computer's host…");
    case "failed":
      return view.reason;
    case "empty":
      return tr("No phone or browser is paired with this computer.");
    case "listed":
      return tr("These devices reach this computer's terminals. Revoking one closes its session at once.");
  }
}

function HostConnection({
  state,
  routeLabel,
}: {
  readonly state: ConnectionState;
  readonly routeLabel: string | undefined;
}) {
  const tr = useT();
  const roundTrip = useHostRoundTrip(measuredConnection(state));
  return (
    <>
      {describe(state, tr)}
      {state.phase === "open" ? (
        <span className="block text-muted-foreground">
          {sessionPathLabel(
            state.path,
            state.directReason,
            state.path === "direct" ? true : undefined,
            state.directKind,
          )}
          {linkFacts(state.connectMs, roundTrip ?? state.directRttMs).map((fact) =>
            fact.kind === "connect"
              ? ` · ${tr("connected in {ms} ms", { ms: fact.ms })}`
              : ` · ${tr("{ms} ms round trip", { ms: fact.ms })}`,
          )}
        </span>
      ) : routeLabel === undefined ? null : (
        <span className="block text-muted-foreground">{routeLabel}</span>
      )}
    </>
  );
}

function PairedHostRows() {
  const tr = useT();
  const state = useConnection();
  const browser = desktopBridge() === null;
  const attachedName = useMachineName(state.phase === "open" ? state.connection : null);
  const settings = useConnectionSettings();
  const route = hostRouteOf(settings);
  const admission = useAdmission(settings.hostId);
  // The host names itself as it answers; that name is kept beside the paired host, so the row still names it once the
  // link drops or the page is loaded again while it is down (#496). The id is only left when no name was ever learned.
  const name = state.phase === "open" ? attachedName : settings.hostName;
  const host = name !== "" ? name : settings.mode === "relay" ? settings.hostId || tr("No host") : settings.loopbackUrl;

  return (
    <>
      <SettingRow
        title={label(<Monitor aria-hidden />, browser ? tr("This browser") : host)}
        description={
          !browser ? tr("This device") : state.phase === "open" ? admissionText(admission) : tr("Not in a mesh")
        }
        control={null}
      />
      <SettingRow
        // The host this browser was paired with, by its pairing: never as the host its traffic goes through (#2531).
        title={label(<Server aria-hidden />, host, browser ? tr("Paired with ") : "")}
        description={<HostConnection state={state} routeLabel={route.label} />}
        control={null}
      />
      {/* A connected browser is in its machine's mesh or being added to it; it is not asked to join one (#3069). */}
      {browser && state.phase !== "open" ? <Button render={<a href="/join" />}>{tr("Join a mesh")}</Button> : null}
    </>
  );
}

/**
 * This device, the host it is set up for, — on this computer's own host — the offer that pairs a new device to it and
 * the devices already paired. The list and the revoke come from the shell, which asks the running host over its
 * token-guarded loopback, so a member revokes a lost phone from the computer it was paired to, with no terminal.
 */
function PairedDevicesSection() {
  const tr = useT();
  const paired = usePairedDevices();
  const { view, note } = paired;
  return (
    <>
      <PairedHostRows />
      <PairDeviceOffer />
      {view.kind === "unsupported" ? null : (
        <>
          <SettingRow
            title={label(<Laptop aria-hidden />, tr("Other devices"))}
            description={devicesDescription(view, tr)}
            control={null}
          />
          {view.kind === "listed"
            ? view.devices.map((device) => (
                <SettingRow
                  key={device.id}
                  title={device.name}
                  description={deviceSummary(device)}
                  control={paired.canRevoke ? <Button onClick={() => paired.ask(device)}>{tr("Revoke")}</Button> : null}
                />
              ))
            : null}
          {note === null ? null : (
            <p role="status" className="text-prose text-muted-foreground">
              {note}
            </p>
          )}
        </>
      )}
      <RevokeDeviceDialog paired={paired} />
    </>
  );
}

export function DevicesSection() {
  const mesh = useBrowserMembership();
  return mesh.phase !== "empty" && desktopBridge() === null ? <MembershipDeviceSection /> : <PairedDevicesSection />;
}
