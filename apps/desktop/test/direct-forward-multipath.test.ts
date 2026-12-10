import { afterEach, expect, test } from "bun:test";
import {
  bytesEqual,
  generateX25519,
  isResumeRequest,
  rawStaticKey,
  secureLink,
  type ByteLink,
  type SecureSession,
} from "@doriface/crypto";
import type { ServerWebSocket } from "bun";
import { WebSocket as NodeWebSocket } from "ws";
import { DirectForwarder } from "../src/main/direct-forward.ts";

const APP = "app://doriface";

interface SocketData {
  readonly role: "relay" | "direct";
  onMessage?: (bytes: Uint8Array) => void;
  onClose?: (code: number, reason: string) => void;
  buffered: Uint8Array[];
}

function wrapServerSocket(ws: ServerWebSocket<SocketData>): ByteLink {
  let closed = false;
  const dataListeners = new Set<(bytes: Uint8Array) => void>();
  const closeListeners = new Set<(error: Error | undefined) => void>();
  ws.data.onMessage = (bytes) => {
    if (dataListeners.size === 0) {
      ws.data.buffered.push(bytes);
      return;
    }
    for (const listener of Array.from(dataListeners)) listener(bytes);
  };
  ws.data.onClose = (code, reason) => {
    if (closed) return;
    closed = true;
    const error = code === 1000 ? undefined : new Error(`closed (${code}: ${reason})`);
    for (const listener of Array.from(closeListeners)) listener(error);
  };
  return {
    send: (bytes) => {
      if (!closed) ws.sendBinary(bytes);
    },
    onData: (listener) => {
      dataListeners.add(listener);
      for (const chunk of ws.data.buffered.splice(0)) listener(chunk);
      return () => dataListeners.delete(listener);
    },
    onClose: (listener) => {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    close: (code = 1000, reason = "") => {
      if (closed) return;
      closed = true;
      ws.close(code, reason);
    },
  };
}

function openNodeByteLink(
  url: string,
  origin: string,
): Promise<{ readonly ws: NodeWebSocket; readonly link: ByteLink }> {
  return new Promise((resolve, reject) => {
    const ws = new NodeWebSocket(url, ["doriface.v1"], { origin });
    const dataListeners = new Set<(bytes: Uint8Array) => void>();
    const closeListeners = new Set<(error: Error | undefined) => void>();
    const buffered: Uint8Array[] = [];
    let opened = false;
    let closed = false;

    const finish = (code: number, reason: string): void => {
      if (closed) return;
      closed = true;
      const error = code === 1000 ? undefined : new Error(`closed (${code}: ${reason})`);
      if (!opened) reject(error ?? new Error("closed before opening"));
      for (const listener of Array.from(closeListeners)) listener(error);
    };

    const link: ByteLink = {
      send: (bytes) => {
        if (ws.readyState === NodeWebSocket.OPEN) ws.send(bytes, { binary: true });
      },
      onData: (listener) => {
        dataListeners.add(listener);
        for (const chunk of buffered.splice(0)) listener(chunk);
        return () => dataListeners.delete(listener);
      },
      onClose: (listener) => {
        closeListeners.add(listener);
        return () => closeListeners.delete(listener);
      },
      close: (code = 1000, reason = "") => {
        if (ws.readyState === NodeWebSocket.OPEN) ws.close(code, reason);
        else if (ws.readyState === NodeWebSocket.CONNECTING) ws.terminate();
      },
    };

    ws.on("open", () => {
      opened = true;
      resolve({ ws, link });
    });
    ws.on("message", (data: Buffer, binary: boolean) => {
      if (!binary) return;
      const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      const copy = new Uint8Array(bytes);
      if (dataListeners.size === 0) buffered.push(copy);
      for (const listener of Array.from(dataListeners)) listener(copy);
    });
    ws.on("close", (code: number, reason: Buffer) => finish(code, reason.toString("utf8")));
    ws.on("error", () => finish(1006, "socket error"));
  });
}

function pingPongOnce(ws: NodeWebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    const onMessage = (data: Buffer, binary: boolean): void => {
      if (!binary && String(data) === "pong") {
        cleanup();
        resolve();
      }
    };
    const onClose = (): void => {
      cleanup();
      reject(new Error("socket closed during ping"));
    };
    const cleanup = (): void => {
      ws.off("message", onMessage);
      ws.off("close", onClose);
    };
    ws.on("message", onMessage);
    ws.on("close", onClose);
    ws.send("ping");
  });
}

async function waitFor<T>(
  predicate: () => T | undefined,
  subscribe: (check: () => void) => () => void,
  timeoutMs = 5_000,
): Promise<T> {
  const existing = predicate();
  if (existing !== undefined) return existing;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    const stop = subscribe(() => {
      const value = predicate();
      if (value !== undefined) {
        clearTimeout(timer);
        stop();
        resolve(value);
      }
    });
  });
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  await Promise.all(
    cleanups
      .splice(0)
      .toReversed()
      .map((stop) => stop()),
  );
});

test("DirectForwarder carries real SecuredLink Relay -> Direct switchLink and abnormal-drop Relay resume with zero loss", async () => {
  const hostId = "a".repeat(26);
  const hostKey = generateX25519();
  const clientKey = generateX25519();
  let hostSession: SecureSession | undefined;
  let activeDirectWs: ServerWebSocket<SocketData> | undefined;
  const hostReceived: string[] = [];
  const clientReceived: string[] = [];
  const clientListeners = new Set<() => void>();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();

  const attachResponder = (link: ByteLink, lanUrls: readonly string[]): void => {
    let firstHandled = false;
    const queued: Uint8Array[] = [];
    const off = link.onData((bytes) => {
      if (firstHandled) {
        queued.push(bytes);
        return;
      }
      firstHandled = true;
      off();
      if (isResumeRequest(bytes)) {
        if (hostSession === undefined) {
          link.close(4413, "no session");
          return;
        }
        const ok = hostSession.accept(link, bytes, queued);
        if (!ok) link.close(4413, "resume refused");
        return;
      }
      let pending: Uint8Array[] = [bytes, ...queued.splice(0)];
      const replayed: ByteLink = {
        send: (out) => link.send(out),
        onClose: (listener) => link.onClose(listener),
        close: (code, reason) => link.close(code, reason),
        onData: (listener) => {
          const stop = link.onData(listener);
          if (pending.length > 0) {
            const batch = pending;
            pending = [];
            queueMicrotask(() => {
              for (const chunk of batch) listener(chunk);
            });
          }
          return stop;
        },
      };
      void (async () => {
        const session = await secureLink(replayed, {
          role: "responder",
          hostId,
          staticKey: rawStaticKey(hostKey),
          lanUrls,
          authorize: (hello) => ({ accept: bytesEqual(hello.remoteStatic, clientKey.publicKey) }),
        });
        session.allowResume();
        hostSession = session;
        session.onData((payload) => {
          const text = decoder.decode(payload);
          hostReceived.push(text);
          session.send(encoder.encode(`ack:${text}`));
        });
      })();
    });
  };

  let directUrl = "";
  const makeServer = (role: "relay" | "direct") =>
    Bun.serve<SocketData>({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request, server) {
        if (server.upgrade(request, { data: { role, buffered: [] } })) return undefined;
        return new Response("upgrade required", { status: 426 });
      },
      websocket: {
        open(ws) {
          if (ws.data.role === "direct") activeDirectWs = ws;
          attachResponder(wrapServerSocket(ws), directUrl === "" ? [] : [directUrl]);
        },
        message(ws, message) {
          if (typeof message === "string") {
            if (message === "ping") ws.sendText("pong");
            return;
          }
          const bytes = message instanceof Uint8Array ? new Uint8Array(message) : new Uint8Array(message);
          ws.data.onMessage?.(bytes);
        },
        close(ws, code, reason) {
          if (activeDirectWs === ws) activeDirectWs = undefined;
          ws.data.onClose?.(code, reason);
        },
      },
    });

  const directServer = makeServer("direct");
  cleanups.push(() => void directServer.stop(true));
  directUrl = `ws://127.0.0.1:${directServer.port}/v1/e2ee`;

  const relayServer = makeServer("relay");
  cleanups.push(() => void relayServer.stop(true));
  const relayUrl = `ws://127.0.0.1:${relayServer.port}/v1/e2ee`;

  const forwarder = new DirectForwarder({ origin: APP });
  cleanups.push(() => forwarder.stop());

  const initialRelay = await openNodeByteLink(relayUrl, APP);
  const clientSession = await secureLink(initialRelay.link, {
    role: "initiator",
    hostId,
    staticKey: rawStaticKey(clientKey),
    remoteStatic: hostKey.publicKey,
  });
  cleanups.push(() => clientSession.close());
  clientSession.allowResume();
  clientSession.onData((payload) => {
    clientReceived.push(decoder.decode(payload));
    for (const listener of clientListeners) listener();
  });
  expect(clientSession.lanUrls).toEqual([directUrl]);

  const waitReply = (expected: string) =>
    waitFor(
      () => (clientReceived.includes(expected) ? true : undefined),
      (fn) => {
        clientListeners.add(fn);
        return () => clientListeners.delete(fn);
      },
    );

  // 1. Exchange encrypted payload over Relay.
  clientSession.send(encoder.encode("m1-relay"));
  await waitReply("ack:m1-relay");

  // 2. Probe 3x ping/pong through DirectForwarder capability bound to directUrl, then switchLink() losslessly.
  const cap = await forwarder.issue(7, directUrl);
  if (!("url" in cap)) throw new Error(`expected forward capability, got ${cap.refused}`);
  const direct = await openNodeByteLink(cap.url, APP);
  await pingPongOnce(direct.ws);
  await pingPongOnce(direct.ws);
  await pingPongOnce(direct.ws);
  await clientSession.switchLink(direct.link, 2_000);
  expect(activeDirectWs).toBeDefined();

  // 3. Exchange encrypted payload over Direct through DirectForwarder.
  clientSession.send(encoder.encode("m2-direct"));
  await waitReply("ack:m2-direct");

  // 4. Abruptly terminate direct link (1006) -> clientSession detaches -> resume immediately on Relay.
  const detached = new Promise<void>((resolve) => {
    const off = clientSession.onDetached(() => {
      off();
      resolve();
    });
  });
  activeDirectWs?.terminate();
  await detached;
  const fallbackRelay = await openNodeByteLink(relayUrl, APP);
  await clientSession.resume(fallbackRelay.link, 2_000);

  // 5. Exchange encrypted payload after Relay fallback with zero loss.
  clientSession.send(encoder.encode("m3-fallback-relay"));
  await waitReply("ack:m3-fallback-relay");

  expect(hostReceived).toEqual(["m1-relay", "m2-direct", "m3-fallback-relay"]);
  expect(clientReceived).toEqual(["ack:m1-relay", "ack:m2-direct", "ack:m3-fallback-relay"]);
});
