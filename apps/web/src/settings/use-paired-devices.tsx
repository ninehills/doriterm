import { MESH_STATUS_DOC, PAIRED_DEVICES_DOC } from "@doriface/protocol";
import { Button, Dialog, t, useT } from "@doriface/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { useConnection } from "../connection/store.ts";
import { desktopDevices, type DesktopDevicesAnswer } from "../desktop/device-bridge.ts";
import type { DesktopPairedDevice } from "../desktop/pair-bridge.ts";
import { rosterFor } from "../roster/roster.ts";
import { devicesFromDoc, pairedDevicesView, type PairedDevicesView } from "./paired-devices.ts";

/** This computer's paired phones and browsers as the shell lists them, and their revoke (Settings and Devices). */
export interface PairedDevices {
  readonly view: PairedDevicesView;
  /** What the last revoke did, or why it failed; null before any. */
  readonly note: string | null;
  /** The device whose revoke waits for the person's yes. */
  readonly revoking: DesktopPairedDevice | null;
  readonly ask: (device: DesktopPairedDevice | null) => void;
  readonly revoke: (device: DesktopPairedDevice) => Promise<void>;
  /**
   * Whether this client can revoke: only the desktop app on the computer the devices were paired to. Elsewhere the list
   * is read from the host's `doriface-devices` document and has no revoke (#2002).
   */
  readonly canRevoke: boolean;
}

/**
 * In the desktop app the list comes from the shell, which asks the running host over its token-guarded loopback, so a
 * member revokes a lost phone from the computer it was paired to, with no terminal. Any other client of the host reads
 * the same list from the host's `doriface-devices` document, over whatever transport it came, and cannot revoke (#2002).
 * It is listed again whenever this computer's mesh status changes and after a gap in its feed, so a device taken into
 * the mesh while the list is shown appears in it (#3271).
 */
export function usePairedDevices(): PairedDevices {
  const devices = useMemo(() => desktopDevices(), []);
  const state = useConnection();
  const connection = state.phase === "open" ? state.connection : null;
  const [paired, setPaired] = useState<DesktopDevicesAnswer | null>(null);
  const [revoking, setRevoking] = useState<DesktopPairedDevice | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const asked = useRef(0);
  useEffect(() => {
    if (devices === null && connection === null) return;
    let live = true;
    const list = (): void => {
      asked.current += 1;
      const mine = asked.current;
      const shown = (answer: DesktopDevicesAnswer): void =>
        live && mine === asked.current ? setPaired(answer) : undefined;
      (devices !== null
        ? devices.list()
        : devicesFromDoc(async (name) =>
            connection === null ? null : (await connection.call("doc.get", { name })).value,
          )
      ).then(shown, (error: unknown) =>
        shown({ state: "unavailable", reason: error instanceof Error ? error.message : String(error) }),
      );
    };
    list();
    const roster = connection === null ? undefined : rosterFor(connection);
    const stops = [
      roster?.onGap(list),
      roster?.onDoc((machine, name) =>
        machine === null && (name === MESH_STATUS_DOC || name === PAIRED_DEVICES_DOC) ? list() : undefined,
      ),
    ];
    return () => {
      live = false;
      for (const stop of stops) stop?.();
    };
  }, [devices, connection]);

  const revoke = async (device: DesktopPairedDevice): Promise<void> => {
    setRevoking(null);
    if (devices === null) return;
    asked.current += 1;
    try {
      const answer = await devices.revoke(device.id);
      if (answer.state === "unavailable") return setNote(answer.reason);
      setPaired({ state: "listed", devices: answer.devices });
      setNote(
        answer.state === "revoked"
          ? t("{name} can no longer reach this computer.", { name: answer.device.name })
          : t("That device was already gone."),
      );
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    }
  };

  const canRevoke = devices !== null;
  return {
    view: pairedDevicesView(paired, canRevoke || connection !== null),
    note,
    revoking,
    ask: (device) => setRevoking(canRevoke ? device : null),
    revoke,
    canRevoke,
  };
}

/** The question before a revoke: it cannot be undone, so Cancel is the default and Revoke names its outcome. */
export function RevokeDeviceDialog({ paired }: { readonly paired: PairedDevices }) {
  const tr = useT();
  const { revoking, ask, revoke } = paired;
  return (
    <Dialog
      open={revoking !== null}
      alert
      title={tr("Revoke {name}?", { name: revoking?.name ?? tr("this device") })}
      description={tr("It loses access to this computer at once and has to be paired again with a new code.")}
      className="w-[min(28rem,calc(100%-2rem))]"
      onOpenChange={(next) => {
        if (!next) ask(null);
      }}
      actions={
        <>
          <Button variant="ghost" onClick={() => ask(null)}>
            {tr("Cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              if (revoking !== null) void revoke(revoking);
            }}
          >
            {tr("Revoke")}
          </Button>
        </>
      }
    />
  );
}
