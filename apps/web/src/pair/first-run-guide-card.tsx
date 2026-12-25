import { Button, cn, useT, type Waiting } from "@doriface/ui";
import { Check } from "lucide-react";
import { useEffect, useRef } from "react";
import { trackOnboardingStep } from "../telemetry/track.ts";
import { type GuideFacts, guideStore, guideSteps, useGuide } from "./first-run-guide.ts";

export interface FirstRunGuideCardProps extends GuideFacts {
  readonly onNew: () => void;
  /** The line a terminal starts over is down: a press says why. */
  readonly waiting: Waiting | null;
  readonly className?: string;
}

/**
 * The first-run steps on a newly paired device (#668), while the guide runs: each step's state, a Start a terminal button
 * for the current agent step, Skip, and Done once every step is done. Renders nothing otherwise.
 */
export function FirstRunGuideCard({ onNew, waiting, className, ...facts }: FirstRunGuideCardProps) {
  const t = useT();
  const guide = useGuide();
  const steps = guideSteps(guide, facts);
  // The agent the person opened, seen in the list: counted as it happens here, not again on a later render or reload.
  const seen = guide.status === "active" && steps.at(-1)?.state === "done";
  const wasSeen = useRef(seen);
  useEffect(() => {
    if (seen && !wasSeen.current) trackOnboardingStep("first_agent_seen");
    wasSeen.current = seen;
  }, [seen]);
  if (guide.status !== "active") return null;
  const finished = steps.every((step) => step.state === "done");
  const agentCurrent = steps.some((step) => step.id === "agent" && step.state === "current");
  const current = steps.findIndex((step) => step.state === "current");
  const heading = finished ? t("You're set") : t("Getting started");
  // Read out politely as it changes, so a step that completes, or the whole card, is heard and not only seen (#834).
  const announcement = finished
    ? t("{heading}: every step is done.", { heading })
    : t("Step {current} of {total}: {label}", {
        current: current + 1,
        total: steps.length,
        label: steps[current]?.label ?? "",
      });
  return (
    <section
      aria-label={t("Getting started")}
      className={cn("m-3 flex flex-col gap-3 rounded-lg border border-border bg-raised p-4 text-sm", className)}
    >
      <h2 className="font-semibold text-foreground">{heading}</h2>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      <ol aria-label={t("Getting started steps")} className="flex flex-col gap-2">
        {steps.map((step, index) => (
          <li
            key={step.id}
            data-step={step.id}
            data-state={step.state}
            aria-current={step.state === "current" ? "step" : undefined}
            className={cn(
              "flex items-center gap-2",
              step.state === "current" ? "font-semibold text-foreground" : "text-muted-foreground",
            )}
          >
            {step.state === "done" ? (
              <Check aria-label={t("done")} className="size-4 text-brand" />
            ) : (
              <span data-numeric aria-hidden className="w-4 text-center">
                {index + 1}
              </span>
            )}
            {step.label}
          </li>
        ))}
      </ol>
      <div className="flex gap-2">
        {finished ? (
          <Button variant="primary" onClick={() => guideStore.finish()}>
            {t("Done")}
          </Button>
        ) : (
          <>
            {agentCurrent ? (
              <Button variant="primary" waiting={waiting} onClick={onNew}>
                {t("Start a terminal")}
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => guideStore.skip()}>
              {t("Skip")}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
