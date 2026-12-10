import { ChevronDown, ChevronRight } from "lucide-react";
import type { CSSProperties } from "react";
import { t, useT } from "../i18n.ts";
import { cn } from "../lib/cn.ts";
import { StatusIndicator, type AgentStatus } from "./status.tsx";

export interface AgentFoldProps {
  readonly name: string;
  readonly folded: boolean;
  readonly disabled?: boolean;
  readonly count: number;
  readonly blocked: number;
  readonly urgency: AgentStatus;
  readonly onToggle: () => void;
  /**
   * Says what the count is ("15 child sessions") and points its chevron at the hidden rows: the phone's card draws the
   * fold inside the card as a quiet pill, where a bare number beside it read as noise (product report, 2026-11-30).
   */
  readonly labeled?: boolean;
  readonly style?: CSSProperties;
  readonly className?: string;
}

const COUNT_TONE: Readonly<Record<AgentStatus, string>> = {
  blocked: "text-status-blocked-text",
  working: "text-status-working-text",
  done: "text-muted-foreground",
  idle: "text-muted-foreground",
  unknown: "text-muted-foreground",
};

const childSessions = (count: number): string =>
  count === 1 ? t("1 child session") : t("{count} child sessions", { count });

const blockedNeeds = (blocked: number): string =>
  blocked === 1 ? t("1 needs you") : t("{count} need you", { count: blocked });

/** Accessible name for the fold toggle, announcing hidden count and any blocked child sessions. */
export function agentFoldLabel(name: string, folded: boolean, count: number, blocked: number): string {
  if (!folded) {
    return count === 1
      ? t("Hide 1 child session of {name}", { name })
      : t("Hide {count} child sessions of {name}", { count, name });
  }
  const base =
    count === 1
      ? t("Show 1 child session of {name}", { name })
      : t("Show {count} child sessions of {name}", { count, name });
  if (blocked <= 0) return base;
  return t("{base}, {needs}", { base, needs: blockedNeeds(blocked) });
}

/**
 * Leading fold control for an agent row with child sessions: a chevron when open, or the hidden count tinted by urgency
 * (plus a Needs you corner badge whenever any hidden child session is blocked) when folded.
 */
export function AgentFold({
  name,
  folded,
  disabled = false,
  count,
  blocked,
  urgency,
  onToggle,
  labeled = false,
  style,
  className,
}: AgentFoldProps) {
  const tr = useT();
  // The card's disclosure row reads as Settings' does: "15 child sessions, collapsed"; the bare fold names its parent.
  const sessions = childSessions(count);
  const labeledBase = folded ? tr("{sessions}, collapsed", { sessions }) : tr("{sessions}, expanded", { sessions });
  const labeledFull =
    blocked > 0 && folded ? tr("{base}, {needs}", { base: labeledBase, needs: blockedNeeds(blocked) }) : labeledBase;
  const baseLabel = labeled ? labeledFull : agentFoldLabel(name, folded, count, blocked);
  const label = disabled ? tr("{label} (unavailable while one of them is open)", { label: baseLabel }) : baseLabel;
  const neutralTone = !folded || (urgency !== "blocked" && urgency !== "working");
  return (
    <button
      type="button"
      data-agent-fold
      aria-expanded={!folded}
      aria-disabled={disabled || undefined}
      aria-label={label}
      title={label}
      style={style}
      onClick={disabled ? undefined : onToggle}
      className={cn(
        "pointer-events-auto relative inline-flex shrink-0 select-none items-center justify-center outline-none",
        // Quiet tactile capsule on the card's foot baseline, keeping a 44 px touch halo via ::after (#3371).
        labeled
          ? "h-5 gap-1 rounded-full border border-border/70 bg-selected/65 px-2 text-[11px] leading-none font-medium"
          : "h-(--row) w-[18px] rounded-md",
        // Hover and press come on at once and fade over --duration-micro; a press scales what the button shows, never the
        // button, so its hit box holds still under the pointer (DESIGN.md 6).
        "transition-[background-color,color,opacity] duration-(--duration-micro) ease-out hover:duration-0 active:duration-0",
        "[&>*]:transition-[scale] [&>*]:duration-(--duration-press) [&>*]:ease-out active:[&>*]:duration-0",
        !disabled &&
          (labeled
            ? "hover:bg-selected active:opacity-75 active:[&>*]:scale-[0.97]"
            : "hover:bg-hover active:[&>*]:scale-90"),
        "motion-reduce:active:[&>*]:scale-none",
        "focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring",
        labeled
          ? "after:absolute after:-inset-x-3 after:-inset-y-[13px]"
          : "after:absolute after:inset-0 coarse:after:inset-y-[min(0px,calc(50%-1.375rem))] coarse:after:-right-0.5 coarse:after:left-[min(-0.25rem,calc(100%-2.75rem+0.125rem))] coarse:after:min-h-11",
        disabled
          ? "cursor-default text-disabled-glyph"
          : folded && !labeled
            ? COUNT_TONE[urgency]
            : folded && blocked > 0
              ? "text-status-blocked-text"
              : "text-muted-foreground",
        !disabled && neutralTone && "hover:text-foreground",
        className,
      )}
    >
      {labeled ? (
        <>
          {folded && blocked > 0 ? <StatusIndicator status="blocked" className="pointer-events-none" /> : null}
          <span data-numeric className="tabular-nums">
            {childSessions(count)}
          </span>
          {folded ? (
            <ChevronRight aria-hidden className="size-3 shrink-0 opacity-75" />
          ) : (
            <ChevronDown aria-hidden className="size-3 shrink-0 opacity-75" />
          )}
        </>
      ) : folded ? (
        <>
          <span data-numeric className="text-2xs leading-none font-semibold tabular-nums">
            {count}
          </span>
          {blocked > 0 ? (
            <StatusIndicator
              status="blocked"
              className="pointer-events-none absolute top-0.5 right-0 size-2.5 [&>span]:text-[9px]"
            />
          ) : null}
        </>
      ) : (
        <ChevronDown aria-hidden className="size-3 shrink-0" />
      )}
    </button>
  );
}
