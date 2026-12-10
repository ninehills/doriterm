import type { ByteLink } from "@doriface/client";
import { directForwardBridge } from "../desktop/bridge.ts";
import { DIRECT_SUBPROTOCOL, DirectFailure, openDirectLink } from "./direct-attempt.ts";

/** Whether a plain `ws://` address to another machine can be reached at all here: only through the desktop shell (#449). */
export function canForwardPlainWs(scope: object = globalThis): boolean {
  return directForwardBridge(scope) !== null;
}

/**
 * Requests a single-use desktop forwarder capability bound to `target` and returns a WebSocket to it for multipath
 * probing and lossless hot-switching. Cancels unused capabilities if aborted before upgrade.
 */
export async function openForwardedSocket(target: string, signal: AbortSignal): Promise<WebSocket> {
  if (signal.aborted) throw new DirectFailure("no-answer", "the direct attempt was cancelled");
  const bridge = directForwardBridge();
  if (bridge === null) throw new DirectFailure("blocked", "this page can't open ws:// to another machine; use wss://");
  const answer = await bridge.forward(target);
  if ("refused" in answer) throw new DirectFailure("blocked", answer.refused);
  if (signal.aborted) {
    await bridge.cancel(answer.url);
    throw new DirectFailure("no-answer", "the direct attempt was cancelled");
  }
  try {
    const socket = new WebSocket(answer.url, [DIRECT_SUBPROTOCOL]);
    const onAbort = (): void => {
      void bridge.cancel(answer.url);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    socket.addEventListener("open", () => signal.removeEventListener("abort", onAbort), { once: true });
    socket.addEventListener("close", () => signal.removeEventListener("abort", onAbort), { once: true });
    return socket;
  } catch (error) {
    await bridge.cancel(answer.url);
    throw error;
  }
}

/**
 * Opens the host's direct address through the desktop shell's byte forwarder. The shell copies ciphertext bytes to the
 * address bound to the capability, so this page never opens a socket to another machine and the shell never sees plaintext.
 */
export async function openForwardedLink(target: string, signal: AbortSignal | undefined): Promise<ByteLink> {
  const bridge = directForwardBridge();
  if (bridge === null) throw new DirectFailure("blocked", "this page can't open ws:// to another machine; use wss://");
  const answer = await bridge.forward(target);
  if ("refused" in answer) throw new DirectFailure("blocked", answer.refused);
  try {
    return await openDirectLink(answer.url, signal);
  } catch (error) {
    await bridge.cancel(answer.url);
    throw error;
  }
}
