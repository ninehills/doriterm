import { Button, useT } from "@doriface/ui";
import { useState } from "react";
import { readReattachCounts, resetReattachCounts } from "./reattach-counts.ts";

/** The /perf page's count of how reattaches ended on this device (reattach-counts.ts, #2033). */
export function ReattachCountsPanel({ className }: { readonly className: string }) {
  const t = useT();
  const [counts, setCounts] = useState(readReattachCounts);
  return (
    <section role="group" aria-label={t("Reattach history")} className={className}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-medium">{t("Reattach history")}</h2>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            resetReattachCounts();
            setCounts(readReattachCounts());
          }}
        >
          {t("Reset")}
        </Button>
      </div>
      <div role="status" aria-label={t("Reattach counts")} className="flex flex-wrap gap-3 font-mono text-xs">
        <span>{t("Nothing missed {count}", { count: counts.none })}</span>
        <span>{t("Read back {count}", { count: counts.recovered })}</span>
        <span>{t("Gap {count}", { count: counts.gap })}</span>
        <span>{t("Lines added {count}", { count: counts.lines })}</span>
      </div>
    </section>
  );
}
