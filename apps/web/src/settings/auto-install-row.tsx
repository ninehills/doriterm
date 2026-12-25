import { SettingRow, Switch, useT } from "@doriface/ui";
import type { AutoInstallSetting } from "../desktop/update-setting.ts";
import { useSavedSwitch } from "./use-saved-switch.ts";

/** The desktop app's Install updates automatically: off, a downloaded release waits for a restart or the next quit. */
export function AutoInstallRow({ setting }: { readonly setting: AutoInstallSetting }) {
  const tr = useT();
  const { enabled, change } = useSavedSwitch(setting, "auto install updates");
  const title = tr("Install updates automatically");
  return (
    <SettingRow
      id="setting-auto-install"
      inline
      title={title}
      description={tr(
        "After 15 minutes away, Doriterm restarts into a downloaded update, with a minute's warning. Terminals keep running, and connected devices reconnect within seconds.",
      )}
      control={
        <Switch aria-label={title} checked={enabled ?? false} disabled={enabled === null} onCheckedChange={change} />
      }
    />
  );
}
