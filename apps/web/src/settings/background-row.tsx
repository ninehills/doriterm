import { SettingRow, Switch, useT } from "@doriface/ui";
import type { BackgroundSetting } from "../desktop/bridge.ts";
import { useSavedSwitch } from "./use-saved-switch.ts";

/**
 * The desktop app's Keep running in the background (#1500). The switch waits for the shell's saved answer before it
 * takes a click, and goes back when the shell did not keep a change.
 */
export function BackgroundRow({ setting }: { readonly setting: BackgroundSetting }) {
  const tr = useT();
  const { enabled, change } = useSavedSwitch(setting, "run in background");
  const title = tr("Keep running in the background");
  const description = setting.mac
    ? tr(
        "Closing the window also removes Doriterm from the Dock and the menu bar, so your phone stays connected to this computer. Open Doriterm again to bring the window back.",
      )
    : tr(
        "Closing the window keeps Doriterm running without one, so your phone stays connected to this computer. Open Doriterm again to bring the window back.",
      );
  return (
    <SettingRow
      id="setting-background"
      inline
      title={title}
      description={description}
      control={
        <Switch aria-label={title} checked={enabled ?? false} disabled={enabled === null} onCheckedChange={change} />
      }
    />
  );
}
