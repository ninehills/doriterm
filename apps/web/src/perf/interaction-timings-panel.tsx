import { Button, useT } from "@doriface/ui";
import { useState } from "react";
import {
  readTimings,
  resetTimings,
  summarize,
  TIMING_KINDS,
  type TimingKind,
  type TimingLog,
} from "./interaction-timings.ts";

/** The clipboard write, refused as a rejection where the page has no clipboard (an insecure origin). */
const copyReport = async (text: string): Promise<void> => navigator.clipboard.writeText(text);

const LABEL: Readonly<Record<TimingKind, string>> = {
  firstScreen: "First screen after a load",
  tap: "Tap to next paint",
  terminalOpen: "Tap to terminal drawn",
};

/** Every build's summaries as one line to paste: the same numbers the panel shows, with the device they came from. */
export function timingsReport(log: TimingLog): string {
  const builds = log.builds.map(({ build, samples }) => ({
    build,
    ...Object.fromEntries(TIMING_KINDS.map((kind) => [kind, summarize(samples[kind])])),
  }));
  return JSON.stringify({
    ua: navigator.userAgent,
    dpr: window.devicePixelRatio,
    builds,
    at: new Date().toISOString(),
  });
}

/** The /perf page's timings of what this device waited for, by build (interaction-timings.ts). */
export function InteractionTimingsPanel({ className }: { readonly className: string }) {
  const t = useT();
  const [log, setLog] = useState(() => readTimings());
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <section role="group" aria-label={t("Timings on this device")} className={className}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-medium">{t("Timings on this device")}</h2>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              void copyReport(timingsReport(log)).then(
                () => setCopied("copied"),
                () => setCopied("failed"),
              )
            }
          >
            {copied === "copied" ? t("Copied") : copied === "failed" ? t("Copy failed") : t("Copy timings")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              resetTimings();
              setLog(readTimings());
            }}
          >
            {t("Reset")}
          </Button>
        </div>
      </div>
      {log.builds.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("Nothing timed yet: use the app, then come back.")}</p>
      ) : (
        log.builds.map(({ build, samples }) => (
          <div
            key={build}
            role="status"
            aria-label={t("Timings for {build}", { build })}
            className="flex flex-col gap-1 font-mono text-xs"
          >
            <span className="text-muted-foreground">{build}</span>
            {TIMING_KINDS.map((kind) => {
              const { n, p50, p90, max } = summarize(samples[kind]);
              return (
                <span key={kind}>
                  {t(LABEL[kind])}:{" "}
                  {n === 0
                    ? t("none yet")
                    : t("median {p50} ms, 90% {p90} ms, worst {max} ms ({n})", { p50, p90, max, n })}
                </span>
              );
            })}
          </div>
        ))
      )}
    </section>
  );
}
