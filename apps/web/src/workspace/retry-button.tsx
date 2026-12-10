import { Button, type ButtonProps, useT } from "@doriface/ui";
import { useState } from "react";

export interface RetryButtonProps extends Pick<ButtonProps, "size" | "className" | "variant"> {
  readonly onRetry: () => Promise<void>;
  /** "Try again" unless the surface names the act (a machine's pane says Reconnect). */
  readonly label?: string;
}

/** Try again for a machine: busy until the dial and the re-read settle, so repeated clicks send one dial at a time. */
export function RetryButton({ onRetry, size, className, variant = "secondary", label }: RetryButtonProps) {
  const t = useT();
  const [trying, setTrying] = useState(false);
  const tryAgain = (): void => {
    setTrying(true);
    void onRetry().finally(() => setTrying(false));
  };
  return (
    <Button
      variant={variant}
      loading={trying}
      onClick={tryAgain}
      {...(size === undefined ? {} : { size })}
      {...(className === undefined ? {} : { className })}
    >
      {label ?? t("Try again")}
    </Button>
  );
}
