import { Notice, useT } from "@doriface/ui";
import { isIos } from "../device/install.ts";
import type { StorageMark } from "../storage/storage-mark.ts";

/**
 * What Join a mesh says about an empty launch whose marker was there (#3114, #3159). Each case names its one next step:
 * a cleared app joins again, a cleared Safari tab is steered to the Home Screen app (Safari clears a site's storage after
 * 7 days without use; a Home Screen app keeps its own), a mark that never named its container says only that this site's
 * data is gone, and a sibling container says nothing here was lost.
 */
export function StorageMarkNotice({ mark }: { readonly mark: StorageMark }) {
  const t = useT();
  const ios = isIos();
  switch (mark.kind) {
    case "new":
      return null;
    case "cleared":
      if (mark.container === null) {
        return (
          <div data-storage-mark="cleared">
            <Notice tone="warning" title={t("This site's storage was cleared")}>
              {ios
                ? t(
                    "iOS removed this site's data, and with it the key that joined your mesh, so it starts as a new device. Your machines and their terminals are untouched. Open or paste an invite below to join again.",
                  )
                : t(
                    "The browser removed this site's data, and with it the key that joined your mesh, so it starts as a new device. Your machines and their terminals are untouched. Open or paste an invite below to join again.",
                  )}
            </Notice>
          </div>
        );
      }
      return mark.container === "tab" ? (
        <div data-storage-mark="cleared-tab">
          <Notice
            tone="warning"
            title={ios ? t("Safari cleared this site's data") : t("The browser cleared this site's data")}
          >
            {ios
              ? t(
                  "Safari removes a website's data when it goes 7 days without use, and with it the key that joined your mesh. Add Doriterm to the Home Screen (Share, then Add to Home Screen) and join there once: the app keeps its own storage. Your machines and their terminals are untouched.",
                )
              : t(
                  "The browser removed this site's data, and with it the key that joined your mesh. Open or paste an invite below to join again. Your machines and their terminals are untouched.",
                )}
          </Notice>
        </div>
      ) : (
        <div data-storage-mark="cleared-app">
          <Notice tone="warning" title={t("This device's storage was cleared")}>
            {ios
              ? mark.kept === "kept"
                ? t(
                    "iOS removed this app's data, even though it had agreed to keep it, and with it the key that joined your mesh, so it starts as a new device. Your machines and their terminals are untouched. Open or paste an invite below to join again.",
                  )
                : t(
                    "iOS removed this app's data and with it the key that joined your mesh, so it starts as a new device. Your machines and their terminals are untouched. Open or paste an invite below to join again.",
                  )
              : mark.kept === "kept"
                ? t(
                    "The browser removed this app's data, even though it had agreed to keep it, and with it the key that joined your mesh, so it starts as a new device. Your machines and their terminals are untouched. Open or paste an invite below to join again.",
                  )
                : t(
                    "The browser removed this app's data and with it the key that joined your mesh, so it starts as a new device. Your machines and their terminals are untouched. Open or paste an invite below to join again.",
                  )}
          </Notice>
        </div>
      );
    case "sibling":
      return (
        <div data-storage-mark={`sibling-${mark.from}`}>
          <Notice
            tone="info"
            title={mark.from === "tab" ? t("This app joins on its own") : t("Your Home Screen app is joined")}
          >
            {mark.from === "tab"
              ? t(
                  "An app on the Home Screen keeps its storage apart from the browser tab it was added from, so the tab's pairing does not carry over; nothing was cleared. Open or paste an invite below to join this app once.",
                )
              : t(
                  "This browser tab keeps its storage apart from the Doriterm app on your Home Screen, which stays joined. Open Doriterm from the Home Screen instead; nothing was cleared.",
                )}
          </Notice>
        </div>
      );
  }
}
