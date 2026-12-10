import { Badge } from "@doriface/ui";
import { type ConnectionState, useConnection } from "../connection/store.ts";
import { formatTransportWithRtt, transportShortLabel, transportWord } from "../settings/session-path.ts";

/**
 * How the open session is carried (Local, Direct or Relay), read from the same connection state Settings > Devices
 * describes in full; that transport detail is the chip's tooltip and accessible name. Nothing while no session is open:
 * the header's line then says what the link is doing.
 */
export function RouteChip({ state: overrideState }: { readonly state?: ConnectionState | undefined } = {}) {
  const liveState = useConnection();
  const state = overrideState ?? liveState;
  if (state.phase !== "open") return null;
  const short = transportShortLabel(state.path, state.directKind);
  const detail = formatTransportWithRtt(short, state.path === "direct" ? state.directRttMs : undefined);
  return (
    <span
      role="img"
      title={detail}
      aria-label={`Connection: ${detail}`}
      data-route-chip={state.path}
      className="contents"
    >
      <Badge className="rounded-full px-1.5">{transportWord(state.path, state.directKind)}</Badge>
    </span>
  );
}
