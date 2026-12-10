import { Sheet, Switch, cn, useT } from "@doriface/ui";
import { packEntries, packName } from "../keybar/entries.ts";
import { addPack, removePack } from "../keybar/operations.ts";
import { FAVORITES_PACK_ID, PACKS } from "../keybar/packs.ts";
import type { KeyBarSettings } from "../keybar/settings.ts";
import { keyBarStore } from "../keybar/store.ts";
import { listRowClass, rowDetailClass, rowValueClass } from "./settings-layout.tsx";

export interface PacksSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly settings: KeyBarSettings;
  readonly readOnly: boolean;
}

/** The packs as toggles: a name, one line about what it puts in the bar, its count, and the switch. Nothing else. */
export function PacksSheet({ open, onOpenChange, settings, readOnly }: PacksSheetProps) {
  const tr = useT();
  const rows = [
    ...PACKS.map((entry) => ({ id: entry.id, name: tr(entry.name), description: tr(entry.description) })),
    { id: FAVORITES_PACK_ID, name: packName(FAVORITES_PACK_ID), description: tr("The keys you defined yourself") },
  ];
  return (
    <Sheet title={tr("Packs")} side="bottom" open={open} onOpenChange={onOpenChange}>
      <ul className="flex flex-col">
        {rows.map((row) => {
          const on = settings.packs.includes(row.id);
          const count = row.id === FAVORITES_PACK_ID ? settings.favorites.length : packEntries(settings, row.id).length;
          return (
            <li key={row.id} data-pack-row={row.id} data-list-row className={listRowClass}>
              <div className="min-w-0 flex-1">
                <p className="flex items-baseline gap-2 text-base text-foreground">
                  <span className="min-w-0 truncate">{row.name}</span>
                  {/* The count sits on the title line so the description can ellipsize without eating it. */}
                  <span data-row-value className={cn("ml-auto shrink-0", rowValueClass)}>
                    {count === 1 ? tr("1 key") : tr("{count} keys", { count })}
                  </span>
                </p>
                <p data-row-detail className={cn("truncate", rowDetailClass)}>
                  {row.description}
                </p>
              </div>
              <Switch
                aria-label={
                  on ? tr("Remove {name} pack", { name: row.name }) : tr("Add {name} pack", { name: row.name })
                }
                checked={on}
                disabled={readOnly}
                onCheckedChange={(next: boolean) =>
                  void keyBarStore.update((current) => (next ? addPack(current, row.id) : removePack(current, row.id)))
                }
              />
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
