import {
  type MotionStyle,
  AA_GRAPHIC,
  ansiTextContrast,
  Button,
  IconButton,
  Notice,
  SegmentedControl,
  SettingRow,
  Switch,
  ThemeBrowser,
  useT,
  type ThemeOption,
} from "@doriface/ui";
import { Minus, Plus } from "lucide-react";
import { useRef, useState } from "react";
import {
  appearanceStore,
  themeChoices,
  useAppearance,
  type AppearanceMode,
  type Density,
  type TerminalAppearance,
} from "../appearance/appearance.ts";
import { DEFAULT_APPEARANCE, WINDOW_OPACITY } from "../appearance/stored.ts";
import { desktopTakesWindowOpacity } from "../desktop/bridge.ts";
import { useSystemReducedMotion } from "../appearance/use-system-reduced-motion.ts";
import { useTerminalConfig } from "../ghostty/config-store.ts";
import { isDefault, single } from "../ghostty/config.ts";
import { useActionKeys } from "../keys/use-action-keys.ts";
import { trackFeatureUsed } from "../telemetry/track.ts";
import { useDarkScheme } from "../terminal/use-dark-scheme.ts";
import { stepTerminalFont } from "../workspace/terminal-text-size.ts";
import { importThemeFile } from "./import-theme.ts";

const DEFAULT_PICKS: ReadonlySet<string> = new Set([DEFAULT_APPEARANCE.dark, DEFAULT_APPEARANCE.light]);

/** The Animation style; the system's Reduce Motion holds it at Off and says so. */
function AnimationRow() {
  const tr = useT();
  const appearance = useAppearance();
  const systemReduces = useSystemReducedMotion();
  const motions = [
    { value: "snappy", label: tr("Snappy") },
    { value: "natural", label: tr("Natural") },
    { value: "off", label: tr("Off") },
  ] as const satisfies readonly { value: MotionStyle; label: string }[];
  return (
    <SettingRow
      id="setting-appearance-animation"
      title={tr("Animation")}
      description={
        systemReduces
          ? tr("Reduce Motion is on in this device's settings, so screens cross-fade instead of moving.")
          : tr("Snappy shortens every motion; Off cross-fades instead of moving screens and panels.")
      }
      control={
        <SegmentedControl
          label={tr("Animation")}
          value={systemReduces ? "off" : appearance.motion}
          options={motions}
          disabled={systemReduces}
          onValueChange={(motion) => appearanceStore.update({ motion })}
        />
      }
    />
  );
}

/** How opaque the desktop workspace is over the window's material: one value for the sidebar, the bars and terminals. */
function WindowOpacityRow() {
  const tr = useT();
  const opacity = useAppearance().windowOpacity ?? WINDOW_OPACITY.default;
  return (
    <SettingRow
      id="setting-appearance-window-opacity"
      title={tr("Window opacity")}
      description={tr(
        "How much the sidebar, tab bar, status bar and terminals cover the system material behind the window. It shows on macOS and Windows 11 unless Reduce transparency is on.",
      )}
      control={
        <div className="flex items-center gap-2">
          <input
            type="range"
            aria-label={tr("Window opacity")}
            min={WINDOW_OPACITY.min}
            max={WINDOW_OPACITY.max}
            step={1}
            value={opacity}
            onChange={(event) => appearanceStore.update({ windowOpacity: event.currentTarget.valueAsNumber })}
            className="w-40 accent-foreground"
          />
          <output data-numeric className="min-w-10 text-right text-sm text-foreground tabular-nums">
            {opacity}%
          </output>
        </div>
      }
    />
  );
}

/**
 * The terminals' text size beside the other display choices, stepped as the zoom keys step it; Settings > Terminal has
 * the same font-size among its other keys.
 */
function TextSizeRow() {
  const tr = useT();
  const config = useTerminalConfig();
  const smaller = useActionKeys("app.zoom_out");
  const larger = useActionKeys("app.zoom_in");
  return (
    <SettingRow
      id="setting-appearance-text-size"
      title={tr("Text size")}
      description={tr("The terminals' font size, in points.")}
      control={
        <div className="flex items-center gap-1">
          <IconButton
            label={tr("Smaller terminal text")}
            {...(smaller === undefined ? {} : { keys: smaller })}
            icon={<Minus />}
            onClick={() => stepTerminalFont("app.zoom_out")}
          />
          <output data-numeric className="min-w-14 text-center text-sm text-foreground tabular-nums">
            {single(config, "font-size")} pt
          </output>
          <IconButton
            label={tr("Larger terminal text")}
            {...(larger === undefined ? {} : { keys: larger })}
            icon={<Plus />}
            onClick={() => stepTerminalFont("app.zoom_in")}
          />
          <Button
            variant="ghost"
            disabled={isDefault(config, "font-size")}
            onClick={() => stepTerminalFont("app.zoom_reset")}
          >
            {tr("Reset")}
          </Button>
        </div>
      }
    />
  );
}

/** Light/dark mode, a dark and a light pick from the theme library, density, text size, and herdr-app theme import. */
export function AppearanceSection() {
  const tr = useT();
  const appearance = useAppearance();
  const systemDark = useDarkScheme();
  const picker = useRef<HTMLInputElement | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const modes = [
    { value: "system", label: tr("System") },
    { value: "light", label: tr("Light") },
    { value: "dark", label: tr("Dark") },
  ] as const satisfies readonly { value: AppearanceMode; label: string }[];
  const terminals = [
    { value: "dark", label: tr("Always dark") },
    { value: "app", label: tr("Match app") },
  ] as const satisfies readonly { value: TerminalAppearance; label: string }[];
  const densities = [
    { value: "compact", label: tr("Compact") },
    { value: "comfortable", label: tr("Comfortable") },
    { value: "spacious", label: tr("Spacious") },
  ] as const satisfies readonly { value: Density; label: string }[];
  const importTheme = async (file: File): Promise<void> => {
    try {
      await importThemeFile(file);
      setImportError(null);
    } catch (cause) {
      setImportError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const options: ThemeOption[] = [...themeChoices(appearance.custom)].map(([id, { name, source, theme }]) => ({
    id,
    name,
    source: DEFAULT_PICKS.has(id) ? `${source} · ${tr("Default")}` : source,
    theme,
  }));
  /** The picks the terminals draw with: only the dark one while they stay dark. */
  const includesLight = appearance.terminal === "app";
  /** Picks whose ANSI text colours fall under 3:1 on their own background, as their project ships them. */
  const faint = options
    .filter((option) => option.id === appearance.dark || (includesLight && option.id === appearance.light))
    .filter((option) => ansiTextContrast(option.theme) < AA_GRAPHIC)
    .map((option) => option.name);
  const shownKind = appearance.mode === "system" ? (systemDark ? "dark" : "light") : appearance.mode;

  return (
    <div className="flex flex-col">
      <SettingRow
        id="setting-appearance-mode"
        title={tr("Appearance")}
        description={tr("System follows this device's light or dark setting.")}
        control={
          <SegmentedControl
            label={tr("Appearance")}
            value={appearance.mode}
            options={modes}
            onValueChange={(mode) => appearanceStore.update({ mode })}
          />
        }
      />
      <ThemeBrowser
        options={options}
        dark={appearance.dark}
        light={appearance.light}
        defaultKind={shownKind}
        onPick={(id, kind) => {
          trackFeatureUsed("theme_change");
          appearanceStore.update({ [kind]: id, mode: appearance.mode === "system" ? "system" : kind });
        }}
        className={faint.length === 0 ? "border-b border-border" : ""}
      />
      {faint.length === 0 ? null : (
        <p role="note" className="border-b border-border pb-3 text-prose text-pretty text-muted-foreground">
          {faint.length === 1
            ? tr(
                "{themes} ships some terminal colours below 3:1 on its background. Settings > Terminal > palette overrides any of them (3=#rrggbb); minimum-contrast, which would lift them all, is not available in the web terminal yet.",
                { themes: faint[0] ?? "" },
              )
            : tr(
                "{themes} ship some terminal colours below 3:1 on their background. Settings > Terminal > palette overrides any of them (3=#rrggbb); minimum-contrast, which would lift them all, is not available in the web terminal yet.",
                { themes: faint.join(" and ") },
              )}
        </p>
      )}
      <SettingRow
        id="setting-appearance-terminal"
        title={tr("Terminal")}
        description={tr("Always dark keeps the terminals on the dark theme while the app is light.")}
        control={
          <SegmentedControl
            label={tr("Terminal appearance")}
            value={appearance.terminal}
            options={terminals}
            onValueChange={(terminal) => appearanceStore.update({ terminal })}
          />
        }
      />
      <SettingRow
        id="setting-appearance-density"
        title={tr("Density")}
        description={tr("Row height in the sidebar, lists and menus. The terminals' text has its own size, below.")}
        control={
          <SegmentedControl
            label={tr("Density")}
            value={appearance.density}
            options={densities}
            onValueChange={(density) => appearanceStore.update({ density })}
          />
        }
      />
      {desktopTakesWindowOpacity() ? <WindowOpacityRow /> : null}
      <AnimationRow />
      <TextSizeRow />
      <SettingRow
        id="setting-appearance-wordmark"
        inline
        title={tr("Show app name")}
        description={tr("Show Doriterm beside the icon in the workspace sidebar.")}
        control={
          <Switch
            aria-label={tr("Show app name")}
            checked={appearance.showWordmark}
            onCheckedChange={(showWordmark) => appearanceStore.update({ showWordmark })}
          />
        }
      />
      <SettingRow
        id="setting-appearance-import"
        title={tr("Import a herdr-app theme")}
        description={tr("A herdr-app theme file (.json) imports unchanged.")}
        control={
          <>
            <input
              ref={picker}
              type="file"
              accept="application/json,.json"
              aria-label={tr("Theme file")}
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file !== undefined) void importTheme(file);
              }}
            />
            <Button onClick={() => picker.current?.click()}>{tr("Choose file…")}</Button>
          </>
        }
      />
      {importError === null ? null : (
        <Notice tone="error" title={tr("That theme cannot be used")}>
          {importError}
        </Notice>
      )}
    </div>
  );
}
