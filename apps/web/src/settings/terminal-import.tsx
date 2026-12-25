import { Badge, Button, Dialog, useT } from "@doriface/ui";
import { useState } from "react";
import { terminalConfigStore } from "../ghostty/config-store.ts";
import { mergeConfig, parseGhosttyConfig, type LineStatus, type ParsedConfig } from "../ghostty/parse.ts";
import { serializeGhosttyConfig } from "../ghostty/serialize.ts";
import { download } from "./download.ts";
import { ImportFileButton } from "./import-file-button.tsx";

const STATUS: Readonly<
  Record<LineStatus, { readonly label: string; readonly tone: "done" | "neutral" | "working" | "blocked" }>
> = {
  applies: { label: "Applies", tone: "done" },
  "new-terminals": { label: "New terminals", tone: "done" },
  unsupported: { label: "Not applied", tone: "neutral" },
  invalid: { label: "Invalid", tone: "blocked" },
  unknown: { label: "Unknown", tone: "working" },
};

export function ImportPreview({ parsed, onClose }: { readonly parsed: ParsedConfig; readonly onClose: () => void }) {
  const tr = useT();
  const counts: Record<LineStatus, number> = { applies: 0, "new-terminals": 0, unsupported: 0, invalid: 0, unknown: 0 };
  for (const line of parsed.lines) counts[line.status] += 1;
  const applied = counts.applies + counts["new-terminals"];
  const skipped = counts.invalid + counts.unknown;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={tr("Import this Ghostty config?")}
      description={
        applied === 1
          ? tr("1 key applies, {unsupported} kept but not applied, {skipped} skipped.", {
              unsupported: counts.unsupported,
              skipped,
            })
          : tr("{applied} keys apply, {unsupported} kept but not applied, {skipped} skipped.", {
              applied,
              unsupported: counts.unsupported,
              skipped,
            })
      }
      className="w-[min(36rem,calc(100%-2rem))]"
      actions={
        <>
          <Button variant="ghost" onClick={onClose}>
            {tr("Cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={parsed.config.size === 0}
            onClick={() => {
              void terminalConfigStore.update((current) => mergeConfig(current, parsed.config));
              onClose();
            }}
          >
            {tr("Import")}
          </Button>
        </>
      }
    >
      <ul className="flex max-h-72 flex-col overflow-auto rounded-md border border-border font-mono text-sm">
        {parsed.lines.map((line) => (
          <li
            key={line.line}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-2.5 py-1.5 last:border-b-0"
          >
            <span className="w-6 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{line.line}</span>
            <span title={`${line.key} = ${line.value}`} className="min-w-0 flex-1 truncate text-foreground">
              {line.key} = {line.value}
            </span>
            <Badge tone={STATUS[line.status].tone}>{tr(STATUS[line.status].label)}</Badge>
            {line.reason === undefined ? null : (
              <span className="basis-full pl-9 font-sans text-prose text-muted-foreground">{line.reason}</span>
            )}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

/** Choose a Ghostty config file to preview, or download the current settings as one. */
export function ImportExport({ readOnly }: { readonly readOnly: boolean }) {
  const tr = useT();
  const [parsed, setParsed] = useState<ParsedConfig | null>(null);
  return (
    <div className="contents">
      <ImportFileButton disabled={readOnly} onRead={(text) => setParsed(parseGhosttyConfig(text))}>
        {tr("Import Ghostty config…")}
      </ImportFileButton>
      <Button
        size="sm"
        onClick={() =>
          void terminalConfigStore.loaded.then(() =>
            download("ghostty-config", serializeGhosttyConfig(terminalConfigStore.config)),
          )
        }
      >
        {tr("Export")}
      </Button>
      {parsed === null ? null : <ImportPreview parsed={parsed} onClose={() => setParsed(null)} />}
    </div>
  );
}
