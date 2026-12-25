import { Badge, Button, Sheet, useT } from "@doriface/ui";
import { useNavigate } from "@tanstack/react-router";
import { Check } from "lucide-react";
import { packEntries, packName } from "../keybar/entries.ts";
import { FAVORITES_PACK_ID } from "../keybar/packs.ts";
import { setActivePack } from "../keybar/operations.ts";
import type { KeyBarSettings } from "../keybar/settings.ts";
import { keyBarStore } from "../keybar/store.ts";

export interface PackSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly settings: KeyBarSettings;
}

/**
 * The packs panel: every pack the person turned on, as tabs of the bar. Picking one puts its keys ahead of their own in
 * the row, and the choice stays on this device. Long-press Ctrl opens this panel; the bar's key held down opens it too.
 */
export function PackSheet({ open, onOpenChange, settings }: PackSheetProps) {
  const t = useT();
  const navigate = useNavigate();
  const choose = (id: string | null): void => {
    void keyBarStore.update((current) => setActivePack(current, id));
    onOpenChange(false);
  };
  return (
    <Sheet title={t("Shortcut packs")} side="bottom" open={open} onOpenChange={onOpenChange}>
      <p className="pb-2 text-prose text-muted-foreground">
        {t("A pack's keys lead the bar; your own follow them. Long-press Ctrl opens this panel.")}
      </p>
      {settings.packs.length === 0 ? (
        <p className="pb-2 text-prose text-muted-foreground">{t("No packs yet. Add one in Settings > Keyboard.")}</p>
      ) : (
        <ul className="flex flex-col">
          <li>
            <button
              type="button"
              aria-pressed={settings.activePack === null}
              onClick={() => choose(null)}
              className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-foreground active:bg-selected"
            >
              <span className="min-w-0 flex-1">{t("No pack")}</span>
              {settings.activePack === null ? <Check aria-hidden className="size-4" /> : null}
            </button>
          </li>
          {settings.packs.map((id) => {
            const count = id === FAVORITES_PACK_ID ? settings.favorites.length : packEntries(settings, id).length;
            const active = settings.activePack === id;
            return (
              <li key={id}>
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => choose(id)}
                  className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-foreground active:bg-selected"
                >
                  <span className="min-w-0 flex-1">
                    {t(packName(id))}
                    <span className="block text-xs text-muted-foreground">
                      {count === 1 ? t("1 key") : t("{count} keys", { count })}
                    </span>
                  </span>
                  {active ? <Badge>{t("In the bar")}</Badge> : null}
                  {active ? <Check aria-hidden className="size-4" /> : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <Button
        variant="secondary"
        className="mt-3 w-full"
        onClick={() => {
          onOpenChange(false);
          void navigate({ to: "/settings", hash: "keyboard" });
        }}
      >
        {t("Edit keys and packs")}
      </Button>
    </Sheet>
  );
}
