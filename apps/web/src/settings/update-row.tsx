import { Button, SettingRow, useT } from "@doriface/ui";
import type { PendingUpdate } from "../update/update-store.ts";

export function UpdateRow({ update }: { readonly update: PendingUpdate }) {
  const tr = useT();
  const download = update.apply === "download";
  const restart = update.apply === "restart";
  const title = download
    ? update.version === undefined
      ? tr("A new version is available")
      : tr("Doriterm {version} is available", { version: update.version })
    : update.version === undefined
      ? tr("A new version is ready")
      : tr("Doriterm {version} is ready", { version: update.version });
  const description = download
    ? tr("Download the new installer to update.")
    : restart
      ? tr("Doriterm restarts to install it.")
      : tr("This page reloads to use it.");
  const action = download ? tr("Download update") : restart ? tr("Restart to update") : tr("Reload to update");
  return (
    <SettingRow
      inline
      title={title}
      description={description}
      control={
        <Button variant="primary" onClick={update.run}>
          {action}
        </Button>
      }
    />
  );
}
