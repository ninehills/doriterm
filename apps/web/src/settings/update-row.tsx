import { Button, SettingRow } from "@doriface/ui";
import type { PendingUpdate } from "../update/update-store.ts";

export function UpdateRow({ update }: { readonly update: PendingUpdate }) {
  const download = update.apply === "download";
  const restart = update.apply === "restart";
  const title = download
    ? update.version === undefined
      ? "A new version is available"
      : `Doriterm ${update.version} is available`
    : update.version === undefined
      ? "A new version is ready"
      : `Doriterm ${update.version} is ready`;
  const description = download
    ? "Download the new installer to update."
    : restart
      ? "Doriterm restarts to install it."
      : "This page reloads to use it.";
  const action = download ? "Download update" : restart ? "Restart to update" : "Reload to update";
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
