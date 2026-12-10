import {
  Badge,
  Button,
  IconButton,
  Notice,
  SegmentedControl,
  SettingRow,
  TerminalPreview,
  cn,
  t,
  useT,
  type TerminalLine,
} from "@doriface/ui";
import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { EMPTY_CONFIG, effective, isDefault, withValues, withoutKey, type TerminalConfig } from "../ghostty/config.ts";
import { terminalConfigStore, useTerminalConfig, useTerminalConfigError } from "../ghostty/config-store.ts";
import { KEYS } from "../ghostty/keys.ts";
import { GROUP_LABEL, type Group, type KeyDef } from "../ghostty/schema.ts";
import { asSentence } from "../storage/sentence.ts";
import type { DisplayMode } from "../terminal/prediction-display.ts";
import { predictionModeStore, usePredictionMode } from "../terminal/prediction-mode.ts";
import { SettingsCard, SettingsToolbar, Subgroup, sectionStackClass } from "./settings-layout.tsx";
import { KeyControl } from "./terminal-control.tsx";
import { ImportExport } from "./terminal-import.tsx";

const GROUPS: readonly Group[] = ["font", "cursor", "colors", "spacing", "behavior"];

const PREVIEW: readonly TerminalLine[] = [
  [
    { text: "$ ", color: 2 },
    { text: "bun test", bold: true },
    { text: "  # fi ff ligatures", dim: true },
  ],
  [{ text: "✓ ", color: 2 }, { text: "parse.test.ts" }, { text: "  12 pass", dim: true }],
  [{ text: "✗ ", color: 1 }, { text: "trigger.test.ts" }, { text: "  1 fail", color: 3 }],
  [
    { text: "0 ", color: 0 },
    { text: "1 ", color: 1 },
    { text: "2 ", color: 2 },
    { text: "3 ", color: 3 },
    { text: "4 ", color: 4 },
    { text: "5 ", color: 5 },
    { text: "6 ", color: 6 },
    { text: "7 ", color: 7 },
    { text: "8 ", color: 8 },
    { text: "9 ", color: 9 },
    { text: "10 ", color: 10 },
    { text: "11 ", color: 11 },
    { text: "12 ", color: 12 },
    { text: "13 ", color: 13 },
    { text: "14 ", color: 14 },
    { text: "15", color: 15 },
  ],
  [{ text: "$ ", color: 2 }],
];

function matches(def: KeyDef, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return (
    needle === "" ||
    def.key.includes(needle) ||
    def.label?.toLowerCase().includes(needle) === true ||
    (def.label !== undefined && t(def.label).toLowerCase().includes(needle)) ||
    def.description.toLowerCase().includes(needle) ||
    t(def.description).toLowerCase().includes(needle)
  );
}

const PREDICT_SEARCH_WORDS = ["predict", "local echo", "latency", "typing", "预测", "预测输入", "本地回显", "延迟"];

function matchesPredict(query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  const title = "Show typing before the host echoes it";
  const detail =
    "Draws what you type at once, underlined while the link is slow, and replaces it with the host's own text when it arrives.";
  return (
    title.toLowerCase().includes(needle) ||
    t(title).toLowerCase().includes(needle) ||
    detail.toLowerCase().includes(needle) ||
    t(detail).toLowerCase().includes(needle) ||
    PREDICT_SEARCH_WORDS.some((word) => word.includes(needle))
  );
}

function PredictTypingCard() {
  const tr = useT();
  const predictMode = usePredictionMode();
  const options = [
    { value: "adaptive", label: tr("On slow links") },
    { value: "always", label: tr("Always") },
    { value: "never", label: tr("Off") },
  ] as const satisfies readonly { value: DisplayMode; label: string }[];
  return (
    <SettingsCard>
      <SettingRow
        id="setting-predict-typing"
        title={tr("Show typing before the host echoes it")}
        description={tr(
          "Draws what you type at once, underlined while the link is slow, and replaces it with the host's own text when it arrives.",
        )}
        control={
          <SegmentedControl<DisplayMode>
            label={tr("Show typing before the host echoes it")}
            options={options}
            value={predictMode}
            onValueChange={(mode) => predictionModeStore.set(mode)}
          />
        }
      />
    </SettingsCard>
  );
}

function KeyRow({
  def,
  config,
  readOnly,
}: {
  readonly def: KeyDef;
  readonly config: TerminalConfig;
  readonly readOnly: boolean;
}) {
  const tr = useT();
  const [invalid, setInvalid] = useState<string | null>(null);
  const unsupported = def.support.level === "unsupported";
  const changed = !isDefault(config, def.key);
  return (
    <SettingRow
      id={`terminal-${def.key}`}
      className="items-start"
      {...(def.label === undefined ? {} : { configKey: def.key })}
      title={
        <span className="flex flex-wrap items-center gap-2 font-mono">
          {def.label === undefined ? def.key : tr(def.label)}
          {unsupported ? <Badge>{tr("Not applied")}</Badge> : null}
          {def.support.level === "new-terminals" ? <Badge>{tr("New terminals")}</Badge> : null}
          {/* On the title's line, so the control below has the row's whole width (#2920 review); hidden, not removed,
              while the key is at its default, so nothing moves when it shows. */}
          <IconButton
            label={tr("Reset {key}", { key: def.key })}
            disabled={readOnly}
            icon={<RotateCcw />}
            className={cn("ml-auto", !changed && "invisible")}
            onClick={() => void terminalConfigStore.update((current) => withoutKey(current, def.key))}
          />
        </span>
      }
      description={
        <>
          {tr(def.description)}
          {unsupported ? ` ${tr(def.support.reason)}` : null}
          {invalid === null ? null : <span className="block text-destructive">{invalid}</span>}
        </>
      }
      control={
        <KeyControl
          def={def}
          values={effective(config, def.key)}
          disabled={unsupported || readOnly}
          onCommit={(values) => {
            setInvalid(null);
            void terminalConfigStore.update((current) => withValues(current, def.key, values));
          }}
          onInvalid={setInvalid}
        />
      }
    />
  );
}

/** Live preview, predictive typing behavior, and every Ghostty key the renderer knows, grouped and searchable. */
export function TerminalSection() {
  const tr = useT();
  const config = useTerminalConfig();
  const storageError = useTerminalConfigError();
  const [query, setQuery] = useState("");
  const shown = KEYS.filter((def) => matches(def, query));
  const showPredict = matchesPredict(query);
  return (
    <div className={sectionStackClass}>
      {storageError === null ? null : (
        <Notice tone="error" title={tr("Terminal settings could not be read from this browser's storage")}>
          {tr("Changes are not saved, so the stored terminal settings stay as they are. Reload the page to try again.")}{" "}
          {asSentence(storageError.message)}
        </Notice>
      )}
      <div className="wterm overflow-hidden rounded-lg border border-border" data-terminal-preview>
        <TerminalPreview
          label={tr("Preview of the terminal with these settings")}
          cursor
          lines={PREVIEW}
          className="font-(family-name:--term-font-family) text-(length:--term-font-pixels) leading-(--term-row-height)"
        />
      </div>
      {showPredict ? <PredictTypingCard /> : null}
      <SettingsToolbar
        name={tr("terminal settings")}
        placeholder={tr("keys, e.g. cursor")}
        query={query}
        onQuery={setQuery}
        actions={<ImportExport readOnly={storageError !== null} />}
        reset={
          <Button
            size="sm"
            variant="ghost"
            disabled={config.size === 0 || storageError !== null}
            onClick={() => void terminalConfigStore.update(() => EMPTY_CONFIG)}
          >
            {tr("Reset all")}
          </Button>
        }
      />
      {GROUPS.map((group) => {
        const defs = shown.filter((def) => def.group === group);
        if (defs.length === 0) return null;
        return (
          <Subgroup key={group} id={`terminal-group-${group}`} title={tr(GROUP_LABEL[group])}>
            {defs.map((def) => (
              <KeyRow key={def.key} def={def} config={config} readOnly={storageError !== null} />
            ))}
          </Subgroup>
        );
      })}
      {shown.length === 0 && !showPredict ? (
        <p className="text-prose text-muted-foreground">{tr("No setting matches “{query}”.", { query })}</p>
      ) : null}
    </div>
  );
}
