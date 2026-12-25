import { t } from "@doriface/ui";

/** hc's states in the sidebar's words; the offline notice and action reasons use the same word. */
const LABELS: Readonly<Record<string, string>> = {
  needs_login: "needs login",
  unreachable: "offline",
  connected: "connected",
  connecting: "connecting",
  reconnecting: "reconnecting",
};

export const stateLabel = (state: string): string => {
  const label = LABELS[state];
  return label === undefined ? state : t(label);
};

/** A named machine's state in the same words as its row, also used by notices and action reasons. */
export const stateReason = (state: string, name: string): string => {
  if (state === "needs_login") return t("{name} needs login", { name });
  if (state === "unreachable") return t("{name} is offline", { name });
  if (state === "connecting") return t("{name} is connecting", { name });
  if (state === "reconnecting") return t("{name} is reconnecting", { name });
  if (state === "connected") return t("{name} is connected", { name });
  return t("{name} is {state}", { name, state: stateLabel(state) });
};

/** The existing offline notice's wording, also used when an action must wait for the machine. */
export const offlineReason = (name?: string): string => stateReason("unreachable", name ?? t("the machine"));

/** The offline pane's own title (mockup 08): the pane is where the person looks, so it says what failed, not the state. */
export const unreachableTitle = (name: string): string => t("{name} is unreachable", { name });
