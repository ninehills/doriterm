import { IconButton, SegmentedControl, useT } from "@doriface/ui";
import { Monitor, Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";
import { darkAppearance, subscribeAppearance, toggleAppearance } from "../appearance/appearance.ts";
import { useMachinesContext } from "../workspace/use-machines.ts";
import { type AppMode, setAppMode, useAppMode } from "./mode-store.ts";

export function LoomrModeSwitch() {
  const t = useT();
  return (
    <SegmentedControl<AppMode>
      compact
      label={t("Workspace mode")}
      value={useAppMode()}
      onValueChange={setAppMode}
      options={[
        { value: "terminal", label: t("Terminal") },
        { value: "loomr", label: t("Loomr") },
      ]}
      className="shrink-0 flex-nowrap rounded-full [&>button]:rounded-full [&>button]:text-xs max-[600px]:[&>button]:h-9 max-[600px]:[&>button]:min-w-11 coarse:[&>button]:h-9"
    />
  );
}

export function ThemeToggle() {
  const t = useT();
  const dark = useSyncExternalStore(subscribeAppearance, darkAppearance, () => false);
  return (
    <IconButton
      label={dark ? t("Switch to light mode") : t("Switch to dark mode")}
      icon={dark ? <Sun /> : <Moon />}
      pressed={dark}
      onClick={toggleAppearance}
      className="shrink-0 rounded-full max-[600px]:size-10 coarse:size-10"
    />
  );
}

export function PhoneModeBar() {
  const local = useMachinesContext().entries.find((entry) => entry.local);
  return (
    <div className="col-span-full flex h-(--tabbar-height) w-full min-w-0 shrink-0 items-center gap-2 pb-px text-sm text-muted-foreground">
      <Monitor aria-hidden className="size-4 shrink-0" />
      <span className="flex-1 truncate">{local?.name}</span>
      <ModeControls />
    </div>
  );
}

export function ModeControls() {
  return (
    <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
      <ThemeToggle />
      <LoomrModeSwitch />
    </div>
  );
}
