import { useT } from "@doriface/ui";
import { Lock } from "lucide-react";
import { RelayLock } from "./map-links.tsx";
import { TONE_LABEL, type LinkTone } from "./map-model.ts";

/** The legend: a short sample of each link style on the map now, with its word, then the relay's lock and direct. */
export function MapLegend({
  tones,
  relay,
  direct,
}: {
  readonly tones: readonly LinkTone[];
  readonly relay: boolean;
  readonly direct: boolean;
}) {
  const t = useT();
  return (
    <ul aria-label={t("Legend")} className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
      {relay ? (
        <li className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <svg aria-hidden width={14} height={14} viewBox="-7 -7 14 14" className="dmap-legend-line">
            <RelayLock tone="standby" />
          </svg>
          {t("Through the Encrypted Relay")}
        </li>
      ) : null}
      {tones.map((tone) => (
        <li key={tone} className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <svg aria-hidden width={20} height={8} viewBox="0 0 20 8" className="dmap-legend-line">
            <path d="M1 4 L19 4" className="dmap-link" data-tone={tone} />
          </svg>
          {t(TONE_LABEL[tone])}
        </li>
      ))}
      {direct ? (
        <li className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <svg aria-hidden width={20} height={8} viewBox="0 0 20 8" className="dmap-legend-line">
            <path d="M1 4 L19 4" className="dmap-link" data-tone="standby" data-path="direct" />
          </svg>
          {t("Direct, not through the relay")}
        </li>
      ) : null}
    </ul>
  );
}

/** The line over the map: how many machines answer, their terminals, and how each is reached. */
export function MapStats({
  reachable,
  machines,
  terminals,
  sealed,
  direct,
}: {
  readonly reachable: number;
  readonly machines: number;
  readonly terminals: number;
  readonly sealed: number;
  readonly direct: number;
}) {
  const t = useT();
  return (
    <p
      data-slot="dmap-stats"
      className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground"
    >
      <span>
        <b className="font-semibold text-foreground tabular-nums">{reachable}</b>{" "}
        {t("of {machines} machines reachable", { machines })}
      </span>
      <span>
        <b className="font-semibold text-foreground tabular-nums">{terminals}</b>{" "}
        {terminals === 1 ? t("terminal") : t("terminals")}
      </span>
      <span className="inline-flex items-center gap-1">
        <Lock aria-hidden className="size-3" />
        <b className="font-semibold text-foreground tabular-nums">{sealed}</b> {t("through the Encrypted Relay")}
      </span>
      {direct > 0 ? (
        <span>
          <b className="font-semibold text-foreground tabular-nums">{direct}</b> {t("direct")}
        </span>
      ) : null}
    </p>
  );
}
