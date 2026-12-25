import { Button, cn, IconButton, useT } from "@doriface/ui";
import { ArrowUpCircle, X } from "lucide-react";
import { type UpdateStore, updateStore, useUpdateBanner } from "./update-store.ts";

export interface UpdateBannerProps {
  readonly className?: string;
  readonly store?: UpdateStore;
}

/**
 * Thin, dismissible top banner shown on launch and connect when an update is ready to apply.
 * Renders nothing when up to date or when dismissed for the session or this version.
 */
export function UpdateBanner({ className, store = updateStore }: UpdateBannerProps) {
  const tr = useT();
  const update = useUpdateBanner(store);
  if (update === null) return null;

  const download = update.apply === "download";
  const restart = update.apply === "restart";
  const label = download
    ? update.version === undefined
      ? tr("A new version is available")
      : tr("Doriterm {version} is available", { version: update.version })
    : update.version === undefined
      ? tr("A new version is ready")
      : tr("Doriterm {version} is ready", { version: update.version });
  const action = download ? tr("Download update") : restart ? tr("Restart to update") : tr("Reload to update");

  return (
    <div
      role="status"
      data-slot="update-banner"
      className={cn(
        "flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-border bg-chrome px-3 py-1.5 text-sm text-foreground",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <ArrowUpCircle aria-hidden className="size-4 shrink-0 text-brand" />
        <span className="truncate font-medium">{label}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button variant="primary" size="sm" onClick={update.run}>
          {action}
        </Button>
        {update.version === undefined ? null : (
          <Button
            variant="ghost"
            size="sm"
            aria-label={tr("Don't show again for this version")}
            onClick={() => store.skipVersion()}
          >
            {tr("Don't show again")}
          </Button>
        )}
        <IconButton label={tr("Dismiss update banner")} icon={<X />} size="sm" onClick={() => store.dismissBanner()} />
      </div>
    </div>
  );
}
