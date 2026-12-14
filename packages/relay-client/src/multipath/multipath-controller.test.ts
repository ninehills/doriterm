import { afterEach, describe, expect, test } from "bun:test";
import {
  generateHostIdentity,
  generateX25519,
  isResumeRequest,
  rawStaticKey,
  type SecureSession,
  secureLink,
} from "@doriface/crypto";
import type { ByteLink, Unsubscribe } from "../link.ts";
import { CloseSignal, Inbox } from "../inbox.ts";
import { DIRECT_SUBPROTOCOL, DirectSocketLink } from "./path-prober.ts";
import { MultipathController, type MultipathPolicy, type PathChangeEvent } from "./multipath-controller.ts";

class ServerWsByteLink implements ByteLink {
  readonly #ws: Bun.ServerWebSocket<ServerWsData>;
  readonly #inbox: Inbox;
  readonly #closed = new CloseSignal();

  constructor(ws: Bun.ServerWebSocket<ServerWsData>) {
    this.#ws = ws;
    this.#inbox = new Inbox(() => this.close(1011, "listener error"));
  }

  deliver(bytes: Uint8Array): void {
    this.#inbox.push(bytes);
  }

  peerClosed(code: number): void {
    if (this.#closed.fired) return;
    this.#inbox.clear();
    this.#closed.fire(code === 1000 ? undefined : new Error(`peer closed with ${code}`));
  }

  send(bytes: Uint8Array): void {
    if (this.#closed.fired) throw new Error("server socket closed");
    this.#ws.send(bytes);
  }

  onData(listener: (bytes: Uint8Array) => void): Unsubscribe {
    return this.#inbox.add(listener);
  }

  onClose(listener: (error: Error | undefined) => void): Unsubscribe {
    return this.#closed.add(listener);
  }

  close(code = 1000, reason = ""): void {
    if (this.#closed.fired) return;
    this.#inbox.clear();
    this.#closed.fire(undefined);
    this.#ws.close(code, reason);
  }
}

interface ServerWsData {
  link?: ServerWsByteLink;
  dispatched: boolean;
}

function openClientSocket(url: string): Promise<DirectSocketLink> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, DIRECT_SUBPROTOCOL);
    const cleanup = (): void => {
      ws.removeEventListener("open", onOpen);
      ws.removeEventListener("error", onFail);
      ws.removeEventListener("close", onFail);
    };
    const onOpen = (): void => {
      cleanup();
      resolve(new DirectSocketLink(ws));
    };
    const onFail = (): void => {
      cleanup();
      reject(new Error(`failed to connect to ${url}`));
    };
    ws.addEventListener("open", onOpen, { once: true });
    ws.addEventListener("error", onFail, { once: true });
    ws.addEventListener("close", onFail, { once: true });
  });
}

function startHostEndpoint(
  getSession: () => SecureSession | undefined,
  onNewSession: (link: ServerWsByteLink, first: Uint8Array) => void,
): { readonly url: string; readonly server: ReturnType<typeof Bun.serve>; readonly kill: () => void } {
  const sockets = new Set<Bun.ServerWebSocket<ServerWsData>>();
  const server = Bun.serve<ServerWsData>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request, srv) {
      if (new URL(request.url).pathname === "/v1/e2ee") {
        if (srv.upgrade(request, { data: { dispatched: false } })) return undefined;
      }
      return new Response("not found", { status: 404 });
    },
    websocket: {
      open(ws) {
        sockets.add(ws);
        ws.data.link = new ServerWsByteLink(ws);
      },
      message(ws, message) {
        if (typeof message === "string") {
          if (message === "ping") ws.send("pong");
          else ws.close(1003, "binary frames only");
          return;
        }
        const bytes = new Uint8Array(message);
        const link = ws.data.link;
        if (link === undefined) return;
        if (!ws.data.dispatched) {
          ws.data.dispatched = true;
          const active = getSession();
          if (active !== undefined && isResumeRequest(bytes)) {
            if (!active.accept(link, bytes)) link.close(4413, "resume refused");
            return;
          }
          onNewSession(link, bytes);
          return;
        }
        link.deliver(bytes);
      },
      close(ws, code) {
        sockets.delete(ws);
        ws.data.link?.peerClosed(code);
      },
    },
  });
  const kill = (): void => {
    for (const ws of sockets) ws.terminate();
    sockets.clear();
    void server.stop(true);
  };
  return { url: `ws://127.0.0.1:${server.port}/v1/e2ee`, server, kill };
}

class MessageCollector {
  readonly items: string[] = [];
  readonly #waiters: { readonly count: number; readonly resolve: () => void }[] = [];

  constructor(session: SecureSession) {
    session.onData((chunk) => {
      this.items.push(new TextDecoder().decode(chunk));
      for (let i = this.#waiters.length - 1; i >= 0; i -= 1) {
        const waiter = this.#waiters[i];
        if (waiter !== undefined && this.items.length >= waiter.count) {
          this.#waiters.splice(i, 1);
          waiter.resolve();
        }
      }
    });
  }

  waitFor(count: number): Promise<void> {
    if (this.items.length >= count) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#waiters.push({ count, resolve });
    return promise;
  }
}

class PathWatcher {
  readonly events: PathChangeEvent[] = [];
  readonly #waiters: {
    readonly predicate: (event: PathChangeEvent) => boolean;
    readonly resolve: (event: PathChangeEvent) => void;
  }[] = [];

  record = (event: PathChangeEvent): void => {
    this.events.push(event);
    for (let i = this.#waiters.length - 1; i >= 0; i -= 1) {
      const waiter = this.#waiters[i];
      if (waiter !== undefined && waiter.predicate(event)) {
        this.#waiters.splice(i, 1);
        waiter.resolve(event);
      }
    }
  };

  next(predicate: (event: PathChangeEvent) => boolean): Promise<PathChangeEvent> {
    const { promise, resolve } = Promise.withResolvers<PathChangeEvent>();
    this.#waiters.push({ predicate, resolve });
    return promise;
  }
}

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

const servers: ReturnType<typeof Bun.serve>[] = [];
const controllers: MultipathController[] = [];

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.stop();
  for (const server of servers.splice(0)) void server.stop(true);
});

const FAST_POLICY: MultipathPolicy = {
  initialProbeDelayMs: 0,
  backoffMs: [20, 40],
  pingCount: 3,
  pingIntervalMs: 0,
  probeTimeoutMs: 2_000,
  switchTimeoutMs: 2_000,
  rttAdvantageMs: 10,
  fastDirectRttMs: 50,
};

describe("MultipathController end-to-end with real SecuredLink and Bun.serve", () => {
  test("Relay -> auto-probe hot switch Direct -> Direct drop instant Relay fallback -> Direct recovery with 0 packet loss", async () => {
    const host = generateHostIdentity();
    const device = generateX25519();

    let serverSession: SecureSession | undefined;
    const serverReady = Promise.withResolvers<SecureSession>();

    const handleHandshake = (link: ServerWsByteLink, first: Uint8Array): void => {
      const handshake = secureLink(link, {
        role: "responder",
        hostId: host.hostId,
        staticKey: rawStaticKey(host.noise),
        authorize: () => ({ accept: true }),
      });
      link.deliver(first);
      void handshake.then((established) => {
        established.allowResume();
        serverSession = established;
        serverReady.resolve(established);
        return undefined;
      });
    };

    const relay = startHostEndpoint(() => serverSession, handleHandshake);
    const direct1 = startHostEndpoint(() => serverSession, handleHandshake);
    servers.push(relay.server, direct1.server);

    const initialRelayLink = await openClientSocket(relay.url);
    const clientSession = await secureLink(initialRelayLink, {
      role: "initiator",
      hostId: host.hostId,
      staticKey: rawStaticKey(device),
      remoteStatic: host.noise.publicKey,
    });
    clientSession.allowResume();
    const server = await serverReady.promise;

    const atClient = new MessageCollector(clientSession);
    const atServer = new MessageCollector(server);
    const expectedAtClient: string[] = [];
    const expectedAtServer: string[] = [];

    const sendPair = (label: string): void => {
      clientSession.send(encode(`c-${label}`));
      server.send(encode(`s-${label}`));
      expectedAtServer.push(`c-${label}`);
      expectedAtClient.push(`s-${label}`);
    };

    // Phase 1: Establish traffic over Relay.
    sendPair("relay-1");
    sendPair("relay-2");
    await Promise.all([atClient.waitFor(expectedAtClient.length), atServer.waitFor(expectedAtServer.length)]);

    const watcher = new PathWatcher();
    const switchedToDirect1 = watcher.next((e) => e.path === "direct" && e.url === direct1.url);
    const controller = new MultipathController({
      session: clientSession,
      policy: FAST_POLICY,
      openDirect: (url) => new WebSocket(url, DIRECT_SUBPROTOCOL),
      openRelay: () => openClientSocket(relay.url),
      onPathChange: watcher.record,
      initialCandidates: [
        { url: "ws://127.0.0.1:1/v1/e2ee", kind: "tailscale" },
        { url: direct1.url, kind: "local" },
      ],
    });
    controllers.push(controller);

    // Keep sending bidirectionally while controller probes and hot-switches to Direct.
    sendPair("switch1-a");
    sendPair("switch1-b");
    const firstDirectEvent = await switchedToDirect1;
    expect(firstDirectEvent.transport).toBe("local");
    expect(firstDirectEvent.rttMs).toBeGreaterThanOrEqual(0);
    expect(controller.currentPath()).toEqual(firstDirectEvent);

    sendPair("direct1-1");
    sendPair("direct1-2");
    await Promise.all([atClient.waitFor(expectedAtClient.length), atServer.waitFor(expectedAtServer.length)]);

    // Phase 2: Kill direct server abruptly -> instant fallback to Relay with zero packet loss.
    const fellBackToRelay = watcher.next((e) => e.path === "relay");
    sendPair("before-drop");
    direct1.kill();
    const relayFallbackEvent = await fellBackToRelay;
    expect(relayFallbackEvent.transport).toBe("relay");
    expect(controller.currentPath().path).toBe("relay");

    sendPair("after-fallback-1");
    sendPair("after-fallback-2");
    await Promise.all([atClient.waitFor(expectedAtClient.length), atServer.waitFor(expectedAtServer.length)]);

    // Phase 3: Direct endpoint returns -> updateCandidates resets backoff and hot-switches back to Direct.
    const direct2 = startHostEndpoint(() => serverSession, handleHandshake);
    servers.push(direct2.server);
    const switchedToDirect2 = watcher.next((e) => e.path === "direct" && e.url === direct2.url);
    controller.updateCandidates([{ url: direct2.url, kind: "local" }]);
    sendPair("switch2-mid");
    const secondDirectEvent = await switchedToDirect2;
    expect(secondDirectEvent.transport).toBe("local");
    expect(controller.currentPath().url).toBe(direct2.url);

    sendPair("direct2-final");
    await Promise.all([atClient.waitFor(expectedAtClient.length), atServer.waitFor(expectedAtServer.length)]);

    expect(clientSession.closed).toBe(false);
    expect(server.closed).toBe(false);
    expect(atClient.items).toEqual(expectedAtClient);
    expect(atServer.items).toEqual(expectedAtServer);

    controller.stop();
    clientSession.close();
    server.close();
  });

  test("stays on relay when direct RTT does not meet policy threshold, and switches once relay RTT degrades", async () => {
    const host = generateHostIdentity();
    const device = generateX25519();

    let serverSession: SecureSession | undefined;
    const serverReady = Promise.withResolvers<SecureSession>();

    const handleHandshake = (link: ServerWsByteLink, first: Uint8Array): void => {
      const handshake = secureLink(link, {
        role: "responder",
        hostId: host.hostId,
        staticKey: rawStaticKey(host.noise),
        authorize: () => ({ accept: true }),
      });
      link.deliver(first);
      void handshake.then((established) => {
        established.allowResume();
        serverSession = established;
        serverReady.resolve(established);
        return undefined;
      });
    };

    const relay = startHostEndpoint(() => serverSession, handleHandshake);
    let directProbes = 0;
    const probeObserved = Promise.withResolvers<void>();
    const directServer = Bun.serve<ServerWsData>({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request, srv) {
        if (new URL(request.url).pathname === "/v1/e2ee" && srv.upgrade(request, { data: { dispatched: false } })) {
          return undefined;
        }
        return new Response("not found", { status: 404 });
      },
      websocket: {
        open(ws) {
          ws.data.link = new ServerWsByteLink(ws);
        },
        message(ws, message) {
          if (typeof message === "string") {
            if (message === "ping") {
              setTimeout(() => {
                if (ws.readyState === 1) ws.send("pong");
              }, 15);
            }
            return;
          }
          const bytes = new Uint8Array(message);
          const link = ws.data.link;
          if (link === undefined) return;
          if (!ws.data.dispatched) {
            ws.data.dispatched = true;
            if (serverSession !== undefined && isResumeRequest(bytes)) {
              if (!serverSession.accept(link, bytes)) link.close(4413, "resume refused");
            }
            return;
          }
          link.deliver(bytes);
        },
        close(ws, code) {
          directProbes += 1;
          if (directProbes === 1) probeObserved.resolve();
          ws.data.link?.peerClosed(code);
        },
      },
    });
    servers.push(relay.server, directServer);
    const directUrl = `ws://127.0.0.1:${directServer.port}/v1/e2ee`;

    const initialRelayLink = await openClientSocket(relay.url);
    const clientSession = await secureLink(initialRelayLink, {
      role: "initiator",
      hostId: host.hostId,
      staticKey: rawStaticKey(device),
      remoteStatic: host.noise.publicKey,
    });
    clientSession.allowResume();
    const server = await serverReady.promise;

    const watcher = new PathWatcher();
    const controller = new MultipathController({
      session: clientSession,
      policy: {
        initialProbeDelayMs: 0,
        backoffMs: [],
        pingCount: 2,
        pingIntervalMs: 0,
        probeTimeoutMs: 2_000,
        switchTimeoutMs: 2_000,
        rttAdvantageMs: 10,
        fastDirectRttMs: 5,
      },
      openDirect: (url) => new WebSocket(url, DIRECT_SUBPROTOCOL),
      openRelay: () => openClientSocket(relay.url),
      onPathChange: watcher.record,
      initialRelayRttMs: 12,
      initialCandidates: [{ url: directUrl, kind: "lan" }],
    });
    controllers.push(controller);

    // Direct RTT (~15 ms) > fastDirectRttMs (5) AND > relayRtt - rttAdvantageMs (12 - 10 = 2) -> rejected and closed.
    await probeObserved.promise;
    expect(controller.currentPath().path).toBe("relay");
    expect(watcher.events).toEqual([]);

    // Once relay RTT rises to 80 ms, direct (~15 ms <= 80 - 10) qualifies and switches on triggerProbe().
    const switched = watcher.next((e) => e.path === "direct");
    controller.setRelayRtt(80);
    controller.triggerProbe();
    const event = await switched;
    expect(event.transport).toBe("lan");
    expect(controller.currentPath().path).toBe("direct");

    controller.stop();
    clientSession.close();
    server.close();
  });

  test("stop() cancels in-flight probes and closes probing sockets immediately", async () => {
    const host = generateHostIdentity();
    const device = generateX25519();

    let serverSession: SecureSession | undefined;
    const serverReady = Promise.withResolvers<SecureSession>();
    const relay = startHostEndpoint(
      () => serverSession,
      (link, first) => {
        const handshake = secureLink(link, {
          role: "responder",
          hostId: host.hostId,
          staticKey: rawStaticKey(host.noise),
          authorize: () => ({ accept: true }),
        });
        link.deliver(first);
        void handshake.then((established) => {
          established.allowResume();
          serverSession = established;
          serverReady.resolve(established);
          return undefined;
        });
      },
    );

    const probeOpened = Promise.withResolvers<void>();
    const probeClosed = Promise.withResolvers<number>();
    const hangingDirect = Bun.serve<undefined>({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request, srv) {
        if (srv.upgrade(request, { data: undefined })) return undefined;
        return new Response("nope", { status: 404 });
      },
      websocket: {
        message(_ws, message) {
          if (message === "ping") probeOpened.resolve();
        },
        close(_ws, code) {
          probeClosed.resolve(code);
        },
      },
    });
    servers.push(relay.server, hangingDirect);

    const initialRelayLink = await openClientSocket(relay.url);
    const clientSession = await secureLink(initialRelayLink, {
      role: "initiator",
      hostId: host.hostId,
      staticKey: rawStaticKey(device),
      remoteStatic: host.noise.publicKey,
    });
    clientSession.allowResume();
    const server = await serverReady.promise;

    const controller = new MultipathController({
      session: clientSession,
      policy: {
        ...FAST_POLICY,
        probeTimeoutMs: 60_000,
      },
      openDirect: (url) => new WebSocket(url, DIRECT_SUBPROTOCOL),
      openRelay: () => openClientSocket(relay.url),
      initialCandidates: [{ url: `ws://127.0.0.1:${hangingDirect.port}/v1/e2ee`, kind: "local" }],
    });
    controllers.push(controller);

    await probeOpened.promise;
    controller.stop();
    expect(await probeClosed.promise).toBe(1000);
    expect(controller.currentPath().path).toBe("relay");

    clientSession.close();
    server.close();
  });

  test("abandons immediately without relay recovery when direct link closes with terminal refusal 4401", async () => {
    const host = generateHostIdentity();
    const device = generateX25519();

    let serverSession: SecureSession | undefined;
    const serverReady = Promise.withResolvers<SecureSession>();

    const handleHandshake = (link: ServerWsByteLink, first: Uint8Array): void => {
      const handshake = secureLink(link, {
        role: "responder",
        hostId: host.hostId,
        staticKey: rawStaticKey(host.noise),
        authorize: () => ({ accept: true }),
      });
      link.deliver(first);
      void handshake.then((established) => {
        established.allowResume();
        serverSession = established;
        serverReady.resolve(established);
        return undefined;
      });
    };

    const relay = startHostEndpoint(() => serverSession, handleHandshake);
    const direct = startHostEndpoint(() => serverSession, handleHandshake);
    servers.push(relay.server, direct.server);

    const initialRelayLink = await openClientSocket(relay.url);
    const clientSession = await secureLink(initialRelayLink, {
      role: "initiator",
      hostId: host.hostId,
      staticKey: rawStaticKey(device),
      remoteStatic: host.noise.publicKey,
    });
    clientSession.allowResume();
    const server = await serverReady.promise;

    const watcher = new PathWatcher();
    const switchedToDirect = watcher.next((e) => e.path === "direct");
    let relayRecoveryCalls = 0;
    const controller = new MultipathController({
      session: clientSession,
      policy: FAST_POLICY,
      openDirect: (url) => new WebSocket(url, DIRECT_SUBPROTOCOL),
      openRelay: async () => {
        relayRecoveryCalls += 1;
        return openClientSocket(relay.url);
      },
      onPathChange: watcher.record,
      initialCandidates: [{ url: direct.url, kind: "local" }],
    });
    controllers.push(controller);

    await switchedToDirect;
    const closed = Promise.withResolvers<Error | undefined>();
    clientSession.onClose((error) => closed.resolve(error));

    server.close(4401, "mcp disabled");
    const closeError = await closed.promise;
    expect(closeError).toBeDefined();
    expect(clientSession.closed).toBe(true);
    expect(relayRecoveryCalls).toBe(0);

    controller.stop();
  });
});
