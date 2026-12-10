import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  authMessage,
  CloseCode,
  connectRelayClient,
  decodeMux,
  decodePassPayload,
  ed25519Signer,
  encodeAuthAnswer,
  encodeBatch,
  encodeData,
  encodePassRequest,
  generateSigningKey,
  hostIdOf,
  lookupPairSlot,
  MAX_SESSION_SEND_BYTES,
  MuxType,
  PassBook,
  relayOriginOf,
  type SessionLink,
  Uplink,
} from "@doriface/relay-client";
import { afterEach, describe, expect, test } from "bun:test";
import { parseRelayConfig } from "./config.ts";
import { createStandaloneRelay, type RelaySocketData, type StandaloneRelay } from "./standalone.ts";

const cleanups: (() => void)[] = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

interface RunningRelay {
  readonly url: string;
  readonly dbPath: string;
  readonly relay: StandaloneRelay;
  readonly server: Bun.Server<RelaySocketData>;
}

function startStandalone(env: Record<string, string | undefined> = {}): RunningRelay {
  const dir = mkdtempSync(join(tmpdir(), "doriface-relay-test-"));
  const dbPath = join(dir, "relay.sqlite");
  const config = parseRelayConfig(env);
  const relay = createStandaloneRelay({ relayOrigin: "", dbPath, config });
  const server = Bun.serve<RelaySocketData>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, srv) {
      return relay.handleFetch(req, srv) ?? new Response("not found", { status: 404 });
    },
    websocket: relay.websocket,
  });
  cleanups.push(() => {
    server.stop(true);
    relay.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { url: `http://127.0.0.1:${server.port}`, dbPath, relay, server };
}

function socketWithIp(ip: string): (url: string) => WebSocket {
  return (url) => new WebSocket(url, { headers: { "cf-connecting-ip": ip } });
}

function nextMessage(ws: WebSocket): Promise<Uint8Array | string> {
  return new Promise((resolve, reject) => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      cleanup();
      if (typeof event.data === "string") resolve(event.data);
      else if (event.data instanceof ArrayBuffer) resolve(new Uint8Array(event.data));
      else reject(new Error("unexpected message type"));
    };
    const onClose = (event: CloseEvent): void => {
      cleanup();
      reject(new Error(`socket closed with ${event.code}: ${event.reason}`));
    };
    const cleanup = (): void => {
      ws.removeEventListener("message", onMessage);
      ws.removeEventListener("close", onClose);
    };
    ws.addEventListener("message", onMessage);
    ws.addEventListener("close", onClose);
  });
}

function closedEvent(ws: WebSocket): Promise<{ readonly code: number; readonly reason: string }> {
  return new Promise((resolve) => {
    ws.addEventListener("close", (event) => resolve({ code: event.code, reason: event.reason }), { once: true });
  });
}

describe("standalone Bun relay integration", () => {
  test("serves /healthz, authenticates host uplink, routes sessions, pairing, BATCH, restore, passes and /stats/relay", async () => {
    const { url, dbPath } = startStandalone({
      COUNTS_SYNC: "1",
      RELAY_STATS_TOKEN: "secret-stats-token",
    });

    const health = (await (await fetch(`${url}/healthz`)).json()) as Record<string, unknown>;
    expect(health).toEqual({ ok: true, version: "0.0.0", passes: "on", kid: 1, accepted: [1] });

    // /stats/relay enforces Bearer auth.
    expect((await fetch(`${url}/stats/relay`)).status).toBe(401);
    expect((await fetch(`${url}/stats/relay`, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);

    const secretKey = generateSigningKey();
    const signer = ed25519Signer(secretKey);
    const passBook = await PassBook.create({
      secretKey,
      store: { load: () => new Map(), save: () => {} },
    });

    const sessions: SessionLink[] = [];
    let resolveSession: ((s: SessionLink) => void) | undefined;
    const nextSession = (): Promise<SessionLink> => {
      const existing = sessions.shift();
      if (existing !== undefined) return Promise.resolve(existing);
      return new Promise((resolve) => {
        resolveSession = resolve;
      });
    };

    const answered = Promise.withResolvers<void>();
    const passArrived = Promise.withResolvers<void>();
    passBook.onPass(() => passArrived.resolve());

    const uplink = await Uplink.start({
      relayUrl: url,
      signer,
      proofs: passBook,
      batch: true,
      createSocket: socketWithIp("198.51.100.1"),
      onState: (state) => {
        if (state.state === "answered") answered.resolve();
      },
      onSession: (session) => {
        if (resolveSession !== undefined) {
          const cb = resolveSession;
          resolveSession = undefined;
          cb(session);
        } else {
          sessions.push(session);
        }
      },
    });
    cleanups.push(() => uplink.stop());
    await answered.promise;
    await passArrived.promise;

    // Signed pairing slot registration & lookup with CORS headers.
    const noisePub = crypto.getRandomValues(new Uint8Array(32));
    const expiresAt = Date.now() + 10 * 60 * 1000;
    expect(await uplink.registerPairSlot("AB3", noisePub, expiresAt)).toBe("registered");
    const corsRes = await fetch(`${url}/v1/pair/AB3`, { headers: { "cf-connecting-ip": "198.51.100.2" } });
    expect(corsRes.status).toBe(200);
    expect(corsRes.headers.get("access-control-allow-origin")).toBe("*");

    const record = await lookupPairSlot({
      relayUrl: url,
      code: "AB30 0000",
      fetch: (target) => fetch(target, { headers: { "cf-connecting-ip": "198.51.100.3" } }),
    });
    expect(record?.hostId).toBe(uplink.hostId);
    expect(record?.noiseStaticPub).toEqual(noisePub);

    // Client session round-trip (with proof!) and byte accounting.
    const relayOrigin = relayOriginOf(url);
    expect(passBook.presents(relayOrigin)).toBe(true);
    const client = await connectRelayClient({
      relayUrl: url,
      hostId: uplink.hostId,
      proofs: passBook,
      bestOf: 1,
      createSocket: socketWithIp("198.51.100.4"),
    });
    cleanups.push(() => client.close());
    const hostSession = await nextSession();
    const gotAtHost = new Promise<Uint8Array>((resolve) => hostSession.onData(resolve));
    const gotAtClient = new Promise<Uint8Array>((resolve) => client.onData(resolve));
    const up = crypto.getRandomValues(new Uint8Array(1234));
    const down = crypto.getRandomValues(new Uint8Array(5678));
    client.send(up);
    await hostSession.send(down);
    expect(await gotAtHost).toEqual(up);
    expect(await gotAtClient).toEqual(down);

    // Oversized message closes with 1009.
    const rawOversized = new WebSocket(`${url.replace("http", "ws")}/v1/client/${uplink.hostId}`, {
      headers: { "cf-connecting-ip": "198.51.100.5" },
    });
    await new Promise<void>((resolve) => rawOversized.addEventListener("open", () => resolve(), { once: true }));
    await nextSession();
    const oversizedClosed = closedEvent(rawOversized);
    rawOversized.send(new Uint8Array(MAX_SESSION_SEND_BYTES + 1));
    expect((await oversizedClosed).code).toBe(CloseCode.MessageTooBig);

    // /v1/restore/:hostId emits 0x01 OPEN marker and enforces 5/min limit.
    await Array.from({ length: 5 }).reduce<Promise<void>>(
      (prev) =>
        prev.then(async () => {
          const ws = new WebSocket(`${url.replace("http", "ws")}/v1/restore/${uplink.hostId}`, {
            headers: { "cf-connecting-ip": "198.51.100.99" },
          });
          cleanups.push(() => ws.close());
          const restoreSession = await nextSession();
          expect(restoreSession.restore).toBe(true);
          restoreSession.close();
          return undefined;
        }),
      Promise.resolve(),
    );
    const sixthRestore = new WebSocket(`${url.replace("http", "ws")}/v1/restore/${uplink.hostId}`, {
      headers: { "cf-connecting-ip": "198.51.100.99" },
    });
    expect((await closedEvent(sixthRestore)).code).toBe(CloseCode.RateLimited);

    // /stats/relay and SQLite forwarded_bytes match exact bytes forwarded.
    const statsRes = await fetch(`${url}/stats/relay`, {
      headers: { authorization: "Bearer secret-stats-token" },
    });
    expect(statsRes.status).toBe(200);
    const stats = (await statsRes.json()) as {
      readonly days: readonly {
        readonly bucket: string;
        readonly toHostBytes: number;
        readonly toClientBytes: number;
      }[];
    };
    const productDay = stats.days.find((d) => d.bucket === "");
    expect(productDay?.toHostBytes).toBe(up.byteLength);
    expect(productDay?.toClientBytes).toBe(down.byteLength);

    const db = new Database(dbPath, { readonly: true });
    try {
      const bytesRow = db
        .query<{ to_host: number; to_client: number }, []>(
          "SELECT to_host, to_client FROM forwarded_bytes WHERE bucket = ''",
        )
        .get();
      expect(bytesRow).toEqual({ to_host: up.byteLength, to_client: down.byteLength });
    } finally {
      db.close();
    }
  });

  test("handles raw BATCH frames atomically and PASS_KEYS_UNAVAILABLE=1 8-byte PASS frames", async () => {
    const { url } = startStandalone({ PASS_KEYS_UNAVAILABLE: "1" });
    const secret = generateSigningKey();
    const signer = ed25519Signer(secret);
    const hostId = await hostIdOf(signer.publicKey);
    const wsUrl = `${url.replace("http", "ws")}/v1/host/${hostId}?pass=1&batch=1`;

    const ws = new WebSocket(wsUrl, { headers: { "cf-connecting-ip": "198.51.100.10" } });
    ws.binaryType = "arraybuffer";
    cleanups.push(() => ws.close());

    const challenge = await nextMessage(ws);
    expect(challenge instanceof Uint8Array && challenge.byteLength === 32).toBe(true);
    if (!(challenge instanceof Uint8Array)) throw new Error("expected binary challenge");
    const sig = await signer.sign(authMessage(relayOriginOf(wsUrl), hostId, challenge));
    ws.send(encodeAuthAnswer(signer.publicKey, sig));

    // First frame is 8-byte clock-only PASS when keys are unavailable.
    const firstFrameBytes = await nextMessage(ws);
    if (!(firstFrameBytes instanceof Uint8Array)) throw new Error("expected binary PASS");
    const firstFrame = decodeMux(firstFrameBytes);
    expect(firstFrame.type).toBe(MuxType.Pass);
    if (firstFrame.type === MuxType.Pass) {
      const decoded = decodePassPayload(firstFrame.payload);
      expect(decoded?.pass).toBeUndefined();
      expect(decoded?.relayNowMs).toBeGreaterThan(0);
    }

    // Valid BATCH with two DATA frames delivers both to client.
    const client = new WebSocket(`${url.replace("http", "ws")}/v1/client/${hostId}`, {
      headers: { "cf-connecting-ip": "198.51.100.11" },
    });
    client.binaryType = "arraybuffer";
    cleanups.push(() => client.close());
    const openBytes = await nextMessage(ws);
    if (!(openBytes instanceof Uint8Array)) throw new Error("expected OPEN");
    const open = decodeMux(openBytes);
    expect(open.type).toBe(MuxType.Open);

    const p1 = nextMessage(client);
    ws.send(
      encodeBatch([encodeData(open.sessionId, Uint8Array.of(10, 20)), encodeData(open.sessionId, Uint8Array.of(30))]),
    );
    expect(await p1).toEqual(Uint8Array.of(10, 20));
    expect(await nextMessage(client)).toEqual(Uint8Array.of(30));

    // Malformed BATCH (non-empty PASS request inside) fails atomically and closes uplink with 4402.
    const badBatch = encodeBatch([encodeData(open.sessionId, Uint8Array.of(99)), encodePassRequest()]);
    // Corrupt last inner frame length to trigger atomic malformed BATCH refusal.
    const truncated = badBatch.slice(0, badBatch.byteLength - 1);
    const closed = closedEvent(ws);
    ws.send(truncated);
    expect((await closed).code).toBe(CloseCode.RelayProtocolError);
  });
});
