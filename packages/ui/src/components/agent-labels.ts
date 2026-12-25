import { t } from "../i18n.ts";
import type { AgentFoldProps } from "./agent-fold.tsx";

/** The todo progress in words, for the label and the tooltip. */
export const todoLabel = (todo: { readonly done: number; readonly total: number }): string =>
  t("{done} of {total} tasks done", { done: todo.done, total: todo.total });

export const childSessions = (count: number): string =>
  count === 1 ? t("1 child session") : t("{count} child sessions", { count });

const blockedNeeds = (blocked: number): string =>
  blocked === 1 ? t("1 needs you") : t("{count} need you", { count: blocked });

/** Both fold styles announce the hidden count and any blocked child sessions. */
export function agentFoldLabel({ name, folded, count, blocked, labeled, disabled }: AgentFoldProps): string {
  const sessions = childSessions(count);
  let base: string;
  if (labeled) {
    const labeledBase = folded ? t("{sessions}, collapsed", { sessions }) : t("{sessions}, expanded", { sessions });
    base =
      blocked > 0 && folded ? t("{base}, {needs}", { base: labeledBase, needs: blockedNeeds(blocked) }) : labeledBase;
  } else if (!folded) {
    base =
      count === 1
        ? t("Hide 1 child session of {name}", { name })
        : t("Hide {count} child sessions of {name}", { count, name });
  } else {
    const showBase =
      count === 1
        ? t("Show 1 child session of {name}", { name })
        : t("Show {count} child sessions of {name}", { count, name });
    base = blocked > 0 ? t("{base}, {needs}", { base: showBase, needs: blockedNeeds(blocked) }) : showBase;
  }
  return disabled ? t("{label} (unavailable while one of them is open)", { label: base }) : base;
}
