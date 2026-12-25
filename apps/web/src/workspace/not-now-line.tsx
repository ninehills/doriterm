import { useT } from "@doriface/ui";
import { notNowText } from "./connection-notices.ts";

/**
 * The one neutral line a question shows while its action cannot run now (#2455): why, and that the action comes back by
 * itself. It is not an error: nothing was tried, so the error notice is kept for a write that really failed.
 */
export function NotNowLine({ action, why }: { readonly action: string; readonly why: string }) {
  const t = useT();
  return (
    <p className="text-prose text-muted-foreground">
      {notNowText(why, t("{action} comes back by itself once the machine can take it.", { action }))}
    </p>
  );
}
