import type { MeshPendingJoin } from "@doriface/protocol";
import { t } from "@doriface/ui";
import type { Answered } from "./mesh-reader.ts";
import type { PendingAnswer } from "./groups.ts";

/** What a join that takes no answer says: the host's word on the last one, never more than the host said (#2936). */
export function settledText(state: Exclude<PendingAnswer, "open" | "expired">, name: string, holder: string): string {
  switch (state) {
    case "sending":
      return t("Sending the answer to {holder}", { holder });
    case "approve":
      return t("Waiting for {name} to confirm the code", { name });
    case "deny":
      return t("Denied: the codes differed. Open a new invite.");
    case "gone":
      return t("{holder} no longer holds this join: it expired or was answered elsewhere. Open a new invite.", {
        holder,
      });
  }
}

/** The holder's reason for refusing the last answer to this join, when it refused one. */
export const refusalText = (
  join: MeshPendingJoin,
  holder: string,
  answered: Answered | undefined,
): string | undefined =>
  answered?.nonce === join.nonce && answered.outcome.kind === "refused"
    ? t("{holder} refused that answer: {reason}", { holder, reason: answered.outcome.reason })
    : undefined;
