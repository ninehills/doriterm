import { useT } from "@doriface/ui";
import { QuietBusy } from "../terminal/quiet-busy.tsx";

/** The phone's list until the core's first answer: a status that says what it waits for, never an empty one. */
export function PhoneListLoading() {
  const t = useT();
  return <QuietBusy label={t("Loading agents")} text={t("Loading agents…")} className="h-full" />;
}
