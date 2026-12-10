import type { OpenDirectSocket } from "@doriface/relay-client";

/** Opens a direct `/v1/e2ee` WebSocket without subprotocol negotiation (the host gateway negotiates none on `/v1/e2ee`). */
export const openHostDirectSocket: OpenDirectSocket = (url, signal) => {
  if (signal.aborted) throw new Error("direct dial aborted");
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  return ws;
};
