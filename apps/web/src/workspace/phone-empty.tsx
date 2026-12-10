import { Button, EmptyState, useT } from "@doriface/ui";
import { SquareTerminal } from "lucide-react";

export interface PhoneEmptyProps {
  readonly host: string;
  readonly onNew: () => void;
  readonly onConnect: () => void;
}

/** The phone's list with no terminal: what is missing and the two ways forward. */
export function PhoneEmpty({ host, onNew, onConnect }: PhoneEmptyProps) {
  const t = useT();
  return (
    <EmptyState
      icon={<SquareTerminal aria-hidden />}
      title={t("No terminals yet")}
      description={t("Start a shell on {host}, or connect a device to reach its terminals here.", { host })}
      actions={
        <>
          <Button variant="primary" onClick={onNew}>
            {t("New terminal")}
          </Button>
          <Button onClick={onConnect}>{t("Connect a device")}</Button>
        </>
      }
    />
  );
}
