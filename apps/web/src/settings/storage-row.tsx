import { Button, SettingRow, useT } from "@doriface/ui";
import { useState } from "react";
import { isIos } from "../device/install.ts";
import { keepStorage, type StorageKeeping, useStorageKeeping } from "../storage/keep-storage.ts";
import { type Container, currentContainer } from "../storage/storage-mark.ts";

export type StorageVerdict = "kept" | "best-effort" | "safari-tab";

/**
 * What Settings says about this app's storage. A Safari tab on iOS loses its script storage after 7 days without use
 * whatever persist() answered (WebKit's cap exempts only a Home Screen app), so there it says that, not "Kept" (#3249).
 */
export function storageVerdict(
  keeping: StorageKeeping | null,
  container: Container,
  ios: boolean,
): StorageVerdict | null {
  if (ios && container === "tab") return "safari-tab";
  if (keeping === "kept") return "kept";
  return keeping === "best-effort" ? "best-effort" : null;
}

export function StorageRow() {
  const tr = useT();
  const keeping = useStorageKeeping();
  const [askedAgain, setAskedAgain] = useState(false);
  const verdict = storageVerdict(keeping, currentContainer(), isIos());
  switch (verdict) {
    case null:
      return null;
    case "safari-tab":
      return (
        <div data-storage-verdict={verdict}>
          <SettingRow
            id="setting-storage"
            title={tr("Storage")}
            description={tr(
              "May be cleared: Safari removes a website's key and pairings after 7 days without use. Add Doriterm to the Home Screen and join there once; the app keeps its own storage.",
            )}
            control={null}
          />
        </div>
      );
    case "kept":
      return (
        <div data-storage-verdict={verdict}>
          <SettingRow
            id="setting-storage"
            title={tr("Storage")}
            description={tr("Kept: the browser keeps this app's key and pairings.")}
            control={null}
          />
        </div>
      );
    case "best-effort":
      return (
        <div data-storage-verdict={verdict}>
          <SettingRow
            id="setting-storage"
            inline
            title={tr("Storage")}
            description={
              askedAgain
                ? tr(
                    "Still may be cleared: the browser decides this itself and kept its answer. If it clears this app's key and pairings, the app needs pairing again.",
                  )
                : tr(
                    "May be cleared: the browser can remove this app's key and pairings, and it would then need pairing again.",
                  )
            }
            control={
              askedAgain ? null : (
                <Button
                  size="sm"
                  onClick={() =>
                    void keepStorage()
                      .finally(() => setAskedAgain(true))
                      .catch(() => undefined)
                  }
                >
                  {tr("Ask to keep")}
                </Button>
              )
            }
          />
        </div>
      );
  }
}
