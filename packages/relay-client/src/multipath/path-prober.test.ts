import { afterEach, describe, expect, test } from "bun:test";
import { DIRECT_SUBPROTOCOL, probeDirectCandidate } from "./path-prober.ts";

const servers: ReturnType<typeof Bun.serve>[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    void server.stop(true);
  }
});

function startEchoServer(
  onMessage: (ws: Bun.ServerWebSocket<undefined>, message: string | Buffer<ArrayBuffer>) => void,
): { readonly url: string; readonly closeCodes: number[] } {
  const closeCodes: number[] = [];
  const server = Bun.serve<undefined>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request, srv) {
      if (new URL(request.url).pathname === "/v1/e2ee" && srv.upgrade(request, { data: undefined })) return undefined;
      return new Response("not found", { status: 404 });
    },
    websocket: {
      message(ws, message) {
        onMessage(ws, message);
      },
      close(_ws, code) {
        closeCodes.push(code);
      },
    },
  });
  servers.push(server);
  return { url: `ws://127.0.0.1:${server.port}/v1/e2ee`, closeCodes };
}

describe("probeDirectCandidate", () => {
  test("warms up with pingCount pings, computes median RTT, and returns a live ByteLink", async () => {
    let pingCount = 0;
    const receivedBinary = Promise.withResolvers<Uint8Array>();
    const { url } = startEchoServer((ws, message) => {
      if (message === "ping") {
        pingCount += 1;
        ws.send("pong");
        return;
      }
      if (message instanceof Uint8Array) {
        receivedBinary.resolve(new Uint8Array(message));
        ws.send(new Uint8Array([0x04, 0xaa, 0xbb]));
      }
    });

    const result = await probeDirectCandidate({
      candidate: { url, kind: "local" },
      openDirect: (target) => new WebSocket(target, DIRECT_SUBPROTOCOL),
      pingCount: 3,
      pingIntervalMs: 0,
      timeoutMs: 2_000,
    });

    expect(result).toBeDefined();
    expect(pingCount).toBe(3);
    expect(result?.url).toBe(url);
    expect(result?.kind).toBe("local");
    expect(result?.rttMs).toBeGreaterThanOrEqual(0);

    const reply = Promise.withResolvers<Uint8Array>();
    result?.link.onData((bytes) => reply.resolve(bytes));
    result?.link.send(new Uint8Array([0x04, 0x01, 0x02]));

    expect(await receivedBinary.promise).toEqual(new Uint8Array([0x04, 0x01, 0x02]));
    expect(await reply.promise).toEqual(new Uint8Array([0x04, 0xaa, 0xbb]));
    result?.link.close();
  });

  test("returns undefined and closes with 1000 when pings time out or server closes mid-probe", async () => {
    const serverClosed = Promise.withResolvers<number>();
    const silent = startEchoServer(() => {
      // Never answer ping so probe hits timeoutMs.
    });
    const timedOut = await probeDirectCandidate({
      candidate: { url: silent.url, kind: "local" },
      openDirect: (target) => new WebSocket(target, DIRECT_SUBPROTOCOL),
      pingCount: 3,
      pingIntervalMs: 0,
      timeoutMs: 40,
    });
    expect(timedOut).toBeUndefined();

    let seen = 0;
    const flaky = startEchoServer((ws, message) => {
      if (message !== "ping") return;
      seen += 1;
      if (seen === 1) ws.send("pong");
      else ws.close(1011, "boom");
    });
    const failed = await probeDirectCandidate({
      candidate: { url: flaky.url, kind: "local" },
      openDirect: (target) => new WebSocket(target, DIRECT_SUBPROTOCOL),
      pingCount: 3,
      pingIntervalMs: 0,
      timeoutMs: 2_000,
    });
    expect(failed).toBeUndefined();

    const abortController = new AbortController();
    const abortedServer = startEchoServer((ws, message) => {
      if (message === "ping") {
        abortController.abort();
        ws.send("pong");
      }
    });
    const closedWatch = Bun.serve<undefined>({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request, srv) {
        if (srv.upgrade(request, { data: undefined })) return undefined;
        return new Response("nope", { status: 404 });
      },
      websocket: {
        message(_ws, message) {
          if (message === "ping") abortController.abort();
        },
        close(_ws, code) {
          serverClosed.resolve(code);
        },
      },
    });
    servers.push(closedWatch);
    expect(abortedServer.url).toContain("/v1/e2ee");

    const aborted = await probeDirectCandidate({
      candidate: { url: `ws://127.0.0.1:${closedWatch.port}/v1/e2ee`, kind: "local" },
      openDirect: (target) => new WebSocket(target, DIRECT_SUBPROTOCOL),
      pingCount: 3,
      pingIntervalMs: 0,
      timeoutMs: 2_000,
      signal: abortController.signal,
    });
    expect(aborted).toBeUndefined();
    expect(await serverClosed.promise).toBe(1000);
  });
});
