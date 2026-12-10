import type { MeshMemberStatus } from "@doriface/protocol";
import { t } from "@doriface/ui";
import { directTransportLabel, formatTransportWithRtt } from "../settings/session-path.ts";

/** Whether this host is exchanging with a member right now, and whether the member is this host. */
export type Reach = "this-host" | "open-session" | "no-session";

/** Presence is the only proof something is reached now; a line herdr holds without a session proves nothing (#754). */
export function reachOf(member: Pick<MeshMemberStatus, "line" | "presence">): Reach {
  if (member.line === "self") return "this-host";
  return member.presence ? "open-session" : "no-session";
}

export const REACH_LABEL: Readonly<Record<Reach, string>> = {
  "this-host": "this host",
  "open-session": "session open now",
  "no-session": "no session now",
};

/** Formatted active transport for a mesh member (`Direct (Tailscale) · 4 ms`, `Direct (LAN)`, `Relay`), or the reach fallback. */
export function memberReachLabel(
  member: Pick<MeshMemberStatus, "line" | "presence" | "transport" | "directRttMs">,
): string {
  const reach = reachOf(member);
  if (reach === "this-host") return t(REACH_LABEL[reach]);
  if (member.presence && member.transport !== undefined) {
    return formatTransportWithRtt(directTransportLabel(member.transport), member.directRttMs);
  }
  return t(REACH_LABEL[reach]);
}
