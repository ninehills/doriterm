import { Button, SettingRow, useT } from "@doriface/ui";
import { useState } from "react";
import type { CoreUpdateSetting, CoreUpdateStatus } from "../desktop/core-update-setting.ts";

function description(tr: ReturnType<typeof useT>, status: CoreUpdateStatus | undefined): string {
  switch (status?.state) {
    case undefined:
      return tr("Checks for a newer herdr-core on this computer.");
    case "available":
      return tr(
        "Installed: {current}. Available: {version}. Terminals stay open during the restart. Some fixes apply only to new terminals.",
        { current: status.current, version: status.version },
      );
    case "current":
      return tr("herdr-core {version} is up to date.", { version: status.version });
    case "updated":
      return tr("herdr-core {version} is running.", { version: status.version });
    case "restored":
      return tr("The update failed. herdr-core {version} was restored and is running.", { version: status.version });
    case "unavailable":
    case "failed":
      return status.message;
  }
}

export function CoreUpdateRow({ setting }: { readonly setting: CoreUpdateSetting }) {
  const tr = useT();
  const [status, setStatus] = useState<CoreUpdateStatus>();
  const [busy, setBusy] = useState(false);
  const offered = status?.state === "available";
  const act = async (): Promise<void> => {
    setBusy(true);
    try {
      setStatus(await (offered ? setting.apply() : setting.check()));
    } catch {
      setStatus({ state: "failed", message: tr("Doriterm could not reach the core updater.") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingRow
      id="setting-core-update"
      inline
      title={tr("herdr-core")}
      description={
        <span role="status">
          {busy ? (offered ? tr("Updating herdr-core…") : tr("Checking for updates…")) : description(tr, status)}
        </span>
      }
      control={
        <Button size="sm" variant={offered ? "primary" : "secondary"} loading={busy} onClick={() => void act()}>
          {offered ? tr("Update to {version}", { version: status.version }) : tr("Check for core updates")}
        </Button>
      }
    />
  );
}
