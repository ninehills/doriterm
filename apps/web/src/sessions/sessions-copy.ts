import { t } from "@doriface/ui";
import { formatAge } from "../workspace/model.ts";

export function restartedAgo(sinceMs: number, nowMs: number): string {
  const age = formatAge(sinceMs, nowMs);
  return age === "<1m" ? t("just now") : t("{age} ago", { age });
}
