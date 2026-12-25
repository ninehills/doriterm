import { Button, EmptyState, useT, type Waiting } from "@doriface/ui";
import { SquareTerminal } from "lucide-react";

export function NoTerminal({ onNew, waiting }: { readonly onNew: () => void; readonly waiting: Waiting | null }) {
  const t = useT();
  return (
    <EmptyState
      className="flex-1"
      icon={<SquareTerminal aria-hidden />}
      title={t("No terminal open")}
      description={t("Start a shell on this host, or pick an agent or a space.")}
      actions={
        <Button variant="primary" waiting={waiting} onClick={onNew}>
          {t("New terminal")}
        </Button>
      }
    />
  );
}
