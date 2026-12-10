import { t } from "@doriface/ui";
import { directPathAvailable } from "../connection/direct-switch.ts";
import type { ConnectionSettings } from "../connection/settings.ts";

/** How this app reaches its host: the relay, or the plaintext loopback gateway a development build uses. */
export type HostRoute = "relay" | "loopback";

export interface HostRouteText {
  readonly route: HostRoute;
  /** The relay's host name or the loopback address, as a person reads it. */
  readonly address: string;
  /** One line under the host's name, or undefined while no host is paired to name a route to. */
  readonly label: string | undefined;
}

type RouteSettings = Pick<ConnectionSettings, "mode" | "relayUrl" | "directUrl" | "loopbackUrl" | "hostId">;

/** A relay or an origin as people read it: its host, without the scheme. */
const addressOf = (url: string): string => (URL.canParse(url) ? new URL(url).host : url);

export function hostRouteOf(settings: RouteSettings, directPath: boolean = directPathAvailable()): HostRouteText {
  if (settings.mode === "loopback") {
    const address = addressOf(settings.loopbackUrl);
    return {
      route: "loopback",
      address,
      label: t("Loopback {address} · plain text, for development", { address }),
    };
  }
  const address = addressOf(settings.relayUrl);
  if (settings.hostId === "") return { route: "relay", address, label: undefined };
  if (!directPath || settings.directUrl === "") {
    return {
      route: "relay",
      address,
      label: t("Through the relay {address} · end-to-end encrypted", { address }),
    };
  }
  return {
    route: "relay",
    address,
    label: t("Through the relay {address}, or direct to {direct} when it answers · end-to-end encrypted", {
      address,
      direct: addressOf(settings.directUrl),
    }),
  };
}
