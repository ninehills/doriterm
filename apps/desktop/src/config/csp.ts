import { DEFAULT_RELAY_URL } from "@doriface/crypto";
import { RELAY_BEST_OF_PORTS } from "@doriface/relay-client";
import { ingestOrigin } from "@doriface/sentry";
import { DEFAULT_OTLP_ENDPOINT } from "@doriface/telemetry";

const httpOriginOf = (candidate: string | undefined, fallback: string): string => {
  const url = candidate === undefined ? null : URL.parse(candidate);
  if (url !== null) {
    if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
    if (url.protocol === "wss:") return `https://${url.host}`;
    if (url.protocol === "ws:") return `http://${url.host}`;
  }
  return new URL(fallback).origin;
};

/** A relay session's first socket and the best-of race's others, on the ports the dialer uses (#1418). */
const relaySocketsOf = (relayOrigin: string): readonly string[] => {
  const url = new URL(relayOrigin);
  const scheme = url.protocol === "http:" ? "ws:" : "wss:";
  return [
    `${scheme}//${url.host}`,
    ...(url.port === "" ? RELAY_BEST_OF_PORTS.map((port) => `${scheme}//${url.hostname}:${port}`) : []),
  ];
};

export interface CspOptions {
  /** The Vite dev server origin; relaxes script and style sources for its inline preamble and HMR. */
  readonly devServer?: string | undefined;
  readonly relayOrigin?: string | undefined;
  readonly telemetryOrigin?: string | undefined;
  /** This build's Sentry DSN, whose ingest origin crash reports go to once the user turns them on (#3469). */
  readonly sentryDsn?: string | undefined;
}

/**
 * The renderer's Content-Security-Policy. Terminals render through WebAssembly. The client's sockets reach the
 * loopback host (and the direct forwarder) over ws://, the relay's sockets and Soniox's real-time hosts over wss://,
 * and every byte past the loopback is end-to-end encrypted. Plain fetches stay on the loopback host, except the relay's
 * pairing-code lookup on its own HTTPS origin (#535) and crash reports to this build's own ingest origin; there is no
 * blanket ws:, wss: or https: source to carry data anywhere else.
 */
/**
 * The one inline style the renderer needs: Base UI's scroll areas insert `<style>` with
 * `.base-ui-disable-scrollbar{scrollbar-width:none}...` to hide the native scrollbar under their own (#499). Allowed by
 * its hash, so style-src stays strict: any other inline style is still refused. test/config.test.ts recomputes it from
 * Base UI's own source, so an upgrade that changes the rule fails there instead of bringing the native scrollbar back.
 */
export const BASE_UI_SCROLLBAR_STYLE_HASH = "'sha256-oqqoJXYjm00P60AyVjP+k2DB1h8xACdejX3s6ewYTEc='";

export function contentSecurityPolicy(options: CspOptions = {}): string {
  const dev = options.devServer !== undefined;
  const inline = dev ? ["'unsafe-inline'"] : [];
  const relayOrigin = httpOriginOf(options.relayOrigin, DEFAULT_RELAY_URL);
  const relaySockets = relaySocketsOf(relayOrigin);
  const telemetryOrigin = httpOriginOf(options.telemetryOrigin, DEFAULT_OTLP_ENDPOINT);
  const sentryOrigin =
    options.sentryDsn === undefined || options.sentryDsn === "" ? undefined : ingestOrigin(options.sentryDsn);
  const connectSources = [
    ...new Set([
      "'self'",
      "ws://127.0.0.1:*",
      "ws://localhost:*",
      "http://127.0.0.1:*",
      "http://localhost:*",
      relayOrigin,
      ...relaySockets,
      ...(telemetryOrigin === relayOrigin ? [] : [telemetryOrigin]),
      "wss://*.soniox.com",
      ...(sentryOrigin === undefined ? [] : [sentryOrigin]),
    ]),
  ];
  const directives: readonly (readonly string[])[] = [
    ["default-src", "'self'"],
    ["script-src", "'self'", "'wasm-unsafe-eval'", ...inline],
    ["style-src", "'self'", BASE_UI_SCROLLBAR_STYLE_HASH, ...inline],
    ["img-src", "'self'", "data:", "blob:"],
    ["font-src", "'self'", "data:"],
    ["connect-src", ...connectSources],
    ["worker-src", "'self'", "blob:"],
    ["manifest-src", "'self'"],
    ["media-src", "'none'"],
    ["object-src", "'none'"],
    ["frame-src", "'none'"],
    ["frame-ancestors", "'none'"],
    ["base-uri", "'none'"],
    ["form-action", "'none'"],
  ];
  return directives.map((directive) => directive.join(" ")).join("; ");
}
