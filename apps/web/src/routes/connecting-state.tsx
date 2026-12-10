import { EmptyState, Spinner, useShownAfter, useT } from "@doriface/ui";

/** "Connecting to your host", once the connect has taken a second: a quick one shows nothing at all (#2768). */
export function ConnectingState() {
  const t = useT();
  const shown = useShownAfter(true);
  return shown ? (
    <EmptyState icon={<Spinner />} title={t("Connecting to your host")} description={t("Opening the session.")} />
  ) : null;
}
