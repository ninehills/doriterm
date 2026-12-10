import type { DirectTransport } from "@doriface/protocol";
import { t } from "@doriface/ui";
import type { ConnectionPath, DirectKind } from "../connection/connect.ts";
import type { DirectReason } from "../connection/direct-attempt.ts";
import { directPathAvailable } from "../connection/direct-switch.ts";

/** Each reason a direct attempt can fail, in the words that say what happened; every variant is named so none falls back. */
const REASONS: Readonly<Record<DirectReason, string>> = {
  blocked: "This page may not open a direct link, so the relay carries it.",
  "unusable-address": "The saved direct address is not usable, so the relay carries it.",
  "no-answer": "The direct link did not answer, so the relay carries it.",
  "could-not-connect": "The direct link could not be opened, so the relay carries it.",
  "authentication-failed": "The direct link failed its security check, so the relay carries it.",
};

const DIRECT_KIND_NAMES: Readonly<Record<DirectKind, string>> = {
  local: "Local",
  lan: "LAN",
  tailscale: "Tailscale",
  public: "Public",
};

/** Human-readable direct endpoint class without exposing raw IP addresses. */
export function directKindName(kind: DirectKind): string {
  return t(DIRECT_KIND_NAMES[kind]);
}

/** Short transport label for a peer link (`Relay`, `Local`, `Direct (LAN)`, `Direct (Tailscale)`, `Direct (Public)`). */
export function directTransportLabel(transport: DirectTransport): string {
  if (transport === "relay") return t("Relay");
  if (transport === "local") return t("Local");
  return t("Direct ({kind})", { kind: directKindName(transport) });
}

/** Single-word badge label for a session transport (`Local`, `Direct`, or `Relay`). */
export function transportWord(path: ConnectionPath, directKind?: DirectKind): string {
  if (path === "loopback" || (path === "direct" && directKind === "local")) return t("Local");
  return path === "direct" ? t("Direct") : t("Relay");
}

/** Concise transport label including direct subdivision (`Local`, `Direct (Tailscale)`, `Direct (LAN)`, `Relay`). */
export function transportShortLabel(path: ConnectionPath, directKind?: DirectKind): string {
  if (path === "loopback") return t("Local");
  if (path === "direct") return directKind === undefined ? t("Direct") : directTransportLabel(directKind);
  return t("Relay");
}

/** Formats a measured RTT in ms without ever showing 0 ms. */
export function formatRtt(rttMs: number | undefined): string | undefined {
  if (rttMs === undefined || !Number.isFinite(rttMs) || rttMs < 0) return undefined;
  return `${Math.max(1, Math.round(rttMs))} ms`;
}

/** Joins a transport label with an optional RTT (`Direct (Tailscale) · 4 ms`). */
export function formatTransportWithRtt(label: string, rttMs?: number): string {
  const rtt = formatRtt(rttMs);
  return rtt === undefined ? label : `${label} · ${rtt}`;
}

/** The same carried path in one word, for the phone header's route chip; the long label is its tooltip. */
export function sessionPathWord(
  path: ConnectionPath,
  directPath: boolean = directPathAvailable(),
  directKind?: DirectKind,
): string {
  if (path === "loopback") return t("Local");
  if (directPath && path === "direct") return directKind === "local" ? t("Local") : t("Direct");
  return t("Relay");
}

/**
 * The session as it is actually carried, not the route as configured: the connection line says what is set up, and only
 * this says what happened (#768).
 */
export function sessionPathLabel(
  path: ConnectionPath,
  directReason?: DirectReason,
  directPath: boolean = directPathAvailable(),
  directKind?: DirectKind,
): string {
  if (!directPath) return path === "loopback" ? t("On this computer") : t("Through the relay");
  switch (path) {
    case "direct":
      return directKind === undefined
        ? t("Direct to this host on this network")
        : t("{transport} to this host", { transport: directTransportLabel(directKind) });
    case "loopback":
      return t("On this computer");
    case "relay":
      return directReason === undefined ? t("Through the relay") : t(REASONS[directReason]);
  }
}
