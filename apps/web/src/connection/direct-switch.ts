import { canForwardPlainWs } from "./direct-forward.ts";

/**
 * Multipath direct probing and lossless hot-switching are enabled for the desktop shell, whose main-process ciphertext
 * forwarder reaches loopback, LAN, and Tailscale `/v1/e2ee` listeners without browser Mixed Content or LNA prompts.
 */
export const DIRECT_PATH_ENABLED: boolean = true;

/**
 * Whether this page may probe and hot-switch onto direct `/v1/e2ee` paths: only inside the desktop shell where the
 * ciphertext forwarder bridge is present. Regular browsers stay relay-only.
 */
export function directPathAvailable(scope: object = globalThis): boolean {
  return DIRECT_PATH_ENABLED && canForwardPlainWs(scope);
}
