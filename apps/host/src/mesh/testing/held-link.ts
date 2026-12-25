import type { ByteLink } from "@doriface/crypto";

/**
 * A link that holds what arrives before its first `onData` listener and drains it to the listeners present at that
 * moment, as `SecuredLink` does: whoever subscribes first takes the held bytes.
 */
export function heldLink(): ByteLink & { arrive(text: string): void } {
  const held: Uint8Array[] = [];
  const listeners = new Set<(bytes: Uint8Array) => void>();
  const drain = () => {
    while (listeners.size > 0) {
      const chunk = held.shift();
      if (chunk === undefined) return;
      for (const listener of listeners) listener(chunk);
    }
  };
  return {
    arrive(text) {
      held.push(new TextEncoder().encode(text));
      drain();
    },
    send: () => undefined,
    onData(listener) {
      listeners.add(listener);
      drain();
      return () => void listeners.delete(listener);
    },
    onClose: () => () => undefined,
    close: () => undefined,
  };
}

export const helloReply = (coreId: string): string =>
  `${JSON.stringify({ jsonrpc: "2.0", id: 0, result: { core: { id: coreId, name: "b" } } })}\n`;
