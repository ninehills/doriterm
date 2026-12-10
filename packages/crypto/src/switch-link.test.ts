import { describe, expect, test } from "bun:test";
import { type ByteLink, CloseCode, Listeners, type Unsubscribe } from "./link.ts";
import { secureLink } from "./secure-link.ts";
import type { SecureSession } from "./secured-link.ts";
import { rawStaticKey } from "./static-key.ts";
import { CodedCloseError, memoryLinkPair } from "./testing/memory-link.ts";
import { acceptAll, collect, device, established, flush, host } from "./testing/secure-link-fixture.ts";

class QueuedEnd implements ByteLink {
  peer: QueuedEnd | undefined;
  closeCode: number | undefined;
  closeReason: string | undefined;
  readonly #data = new Listeners<Uint8Array>();
  readonly #close = new Listeners<Error | undefined>();
  readonly #outbound: (() => void)[] = [];
  #closed = false;

  send(bytes: Uint8Array): void {
    const peer = this.peer;
    if (this.#closed || peer === undefined) throw new Error("queued link is closed");
    const copy = bytes.slice();
    this.#outbound.push(() => peer.#deliver(copy));
  }

  onData(listener: (bytes: Uint8Array) => void): Unsubscribe {
    return this.#data.add(listener);
  }

  onClose(listener: (error: Error | undefined) => void): Unsubscribe {
    return this.#close.add(listener);
  }

  close(code?: number, reason = ""): void {
    if (this.#closed) return;
    this.closeCode = code;
    this.closeReason = reason;
    this.#end(undefined);
    const peer = this.peer;
    if (peer !== undefined) {
      const peerError = code === undefined || code === 1000 ? undefined : new CodedCloseError(code, reason);
      this.#outbound.push(() => peer.#end(peerError));
    }
  }

  get pendingCount(): number {
    return this.#outbound.length;
  }

  step(): boolean {
    const next = this.#outbound.shift();
    if (next === undefined) return false;
    next();
    return true;
  }

  drainAll(): void {
    while (this.step()) {
      // Deliver every queued frame and close in FIFO order.
    }
  }

  #deliver(bytes: Uint8Array): void {
    if (!this.#closed) this.#data.emit(bytes);
  }

  #end(error: Error | undefined): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#close.emit(error);
  }
}

function queuedPair(): readonly [QueuedEnd, QueuedEnd] {
  const a = new QueuedEnd();
  const b = new QueuedEnd();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

function drainPair(a: QueuedEnd, b: QueuedEnd): void {
  while (a.pendingCount > 0 || b.pendingCount > 0) {
    a.drainAll();
    b.drainAll();
  }
}

async function settleQueuedHandshake(a: QueuedEnd, b: QueuedEnd, steps: number): Promise<void> {
  if (steps <= 0) return;
  drainPair(a, b);
  await flush();
  return settleQueuedHandshake(a, b, steps - 1);
}

async function establishedQueued(recordBatching = false) {
  const [clientEnd, hostEnd] = queuedPair();
  const lanUrls = ["ws://100.64.0.10:7766/v1/e2ee", "ws://192.168.1.20:7766/v1/e2ee"];
  const responder = secureLink(hostEnd, {
    role: "responder",
    hostId: host.hostId,
    staticKey: rawStaticKey(host.noise),
    lanUrls,
    authorize: acceptAll,
    recordBatching,
  });
  const initiator = secureLink(clientEnd, {
    role: "initiator",
    hostId: host.hostId,
    staticKey: rawStaticKey(device),
    remoteStatic: host.noise.publicKey,
    recordBatching,
  });
  await settleQueuedHandshake(clientEnd, hostEnd, 8);
  const [client, server] = await Promise.all([initiator, responder]);
  client.allowResume();
  server.allowResume();
  return { client, server, clientEnd, hostEnd, lanUrls };
}

function serveResume(server: SecureSession, hostEnd: ByteLink): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const unsubscribe = hostEnd.onData((first) => {
    unsubscribe();
    resolve(server.accept(hostEnd, first));
  });
  return promise;
}

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decodeAll = (chunks: readonly Uint8Array[]): string[] => chunks.map((chunk) => new TextDecoder().decode(chunk));

describe("SecuredLink.switchLink", () => {
  test.each([
    ["single-record mode", false],
    ["record-batching mode", true],
  ])("hot-switches under asymmetric delay and concurrent traffic with zero loss (%s)", async (_label, batching) => {
    const { client, server, clientEnd, hostEnd, lanUrls } = await establishedQueued(batching);
    expect(client.lanUrls).toEqual(lanUrls);

    const atClient = collect(client);
    const atServer = collect(server);
    const expectedAtClient: string[] = [];
    const expectedAtServer: string[] = [];

    for (let i = 0; i < 5; i += 1) {
      const cMsg = `c-pre-${i}`;
      const sMsg = `s-pre-${i}`;
      client.send(encode(cMsg));
      server.send(encode(sMsg));
      expectedAtServer.push(cMsg);
      expectedAtClient.push(sMsg);
    }
    // Deliver only the first 2 frames in each direction so the rest stay in flight on oldLink.
    clientEnd.step();
    clientEnd.step();
    hostEnd.step();
    hostEnd.step();

    const [newClientEnd, newHostEnd] = queuedPair();
    const accepted = serveResume(server, newHostEnd);
    const switched = client.switchLink(newClientEnd, 5_000);

    // While switching: oldLink keeps delivering stale frames to client, and both sides keep sending.
    hostEnd.step();
    for (let i = 0; i < 4; i += 1) {
      const cMsg = `c-during-${i}`;
      const sMsg = `s-during-${i}`;
      client.send(encode(cMsg));
      server.send(encode(sMsg));
      expectedAtServer.push(cMsg);
      expectedAtClient.push(sMsg);
    }
    // Deliver another in-flight oldLink frame to client while still suspended.
    hostEnd.step();

    // Deliver 0x04 ResumeRequest on newLink to server; server rebinds to newHostEnd and closes old hostEnd (1000).
    newClientEnd.drainAll();
    expect(await accepted).toBe(true);

    // Simulate asymmetric race: oldLink's 1000 close from server arrives at client BEFORE ResumeAnswer on newLink.
    hostEnd.drainAll();
    expect(client.closed).toBe(false);

    // Now deliver ResumeAnswer + replayed records on newLink, then flush client's replay to server.
    newHostEnd.drainAll();
    await switched;
    drainPair(newClientEnd, newHostEnd);
    // Any late frames still queued on old clientEnd must be ignored cleanly.
    clientEnd.drainAll();

    for (let i = 0; i < 5; i += 1) {
      const cMsg = `c-post-${i}`;
      const sMsg = `s-post-${i}`;
      client.send(encode(cMsg));
      server.send(encode(sMsg));
      expectedAtServer.push(cMsg);
      expectedAtClient.push(sMsg);
    }
    drainPair(newClientEnd, newHostEnd);

    expect(client.closed).toBe(false);
    expect(server.closed).toBe(false);
    expect(client.link).toBe(newClientEnd);
    expect(server.link).toBe(newHostEnd);
    expect(hostEnd.closeCode).toBe(1000);
    expect(decodeAll(atClient)).toEqual(expectedAtClient);
    expect(decodeAll(atServer)).toEqual(expectedAtServer);
  });

  test("rolls back to oldLink with zero loss when target rejects (4413), sends corrupt answer (4400), or times out (4408)", async () => {
    const { client, server, clientEnd, hostEnd } = await establishedQueued();
    const atClient = collect(client);
    const atServer = collect(server);
    const expectedAtClient: string[] = [];
    const expectedAtServer: string[] = [];

    const verifyRollback = async (label: string, driveFailure: (newClient: QueuedEnd, newHost: QueuedEnd) => void) => {
      const [newClientEnd, newHostEnd] = queuedPair();
      const attempt = client.switchLink(newClientEnd, 40);

      // In-flight traffic in both directions while suspended.
      server.send(encode(`s-in-${label}-1`));
      server.send(encode(`s-in-${label}-2`));
      expectedAtClient.push(`s-in-${label}-1`, `s-in-${label}-2`);
      hostEnd.drainAll();

      client.send(encode(`c-out-${label}-1`));
      client.send(encode(`c-out-${label}-2`));
      expectedAtServer.push(`c-out-${label}-1`, `c-out-${label}-2`);

      driveFailure(newClientEnd, newHostEnd);
      const err = await attempt.then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(err).toBeInstanceOf(Error);

      // Old link must stay alive and deliver everything in strict nonce order.
      expect(client.closed).toBe(false);
      expect(server.closed).toBe(false);
      expect(client.link).toBe(clientEnd);
      drainPair(clientEnd, hostEnd);

      client.send(encode(`c-after-${label}`));
      server.send(encode(`s-after-${label}`));
      expectedAtServer.push(`c-after-${label}`);
      expectedAtClient.push(`s-after-${label}`);
      drainPair(clientEnd, hostEnd);
    };

    // 1. Target refuses with 4413.
    await verifyRollback("4413", (newClientEnd, newHostEnd) => {
      newHostEnd.onData(() => newHostEnd.close(CloseCode.ResumeRefused, "unknown session"));
      drainPair(newClientEnd, newHostEnd);
    });

    // 2. Target returns invalid resume answer (4400).
    await verifyRollback("4400", (newClientEnd, newHostEnd) => {
      newHostEnd.onData(() => newHostEnd.send(encode("bogus-answer")));
      drainPair(newClientEnd, newHostEnd);
    });

    // 3. Target never answers -> hits switchLink timeoutMs (4408).
    await verifyRollback("4408", (newClientEnd) => {
      newClientEnd.drainAll();
    });

    expect(decodeAll(atClient)).toEqual(expectedAtClient);
    expect(decodeAll(atServer)).toEqual(expectedAtServer);
  });

  test("handles repeated Relay <-> Direct back-and-forth hot switches with continuous traffic", async () => {
    const { client, server, clientEnd: initialClient, hostEnd: initialHost } = await establishedQueued();
    const atClient = collect(client);
    const atServer = collect(server);
    const expectedAtClient: string[] = [];
    const expectedAtServer: string[] = [];
    const boundLinks: ByteLink[] = [];
    client.onLink((link) => boundLinks.push(link));

    const runRound = async (round: number, curClient: QueuedEnd, curHost: QueuedEnd): Promise<void> => {
      if (round >= 6) return;
      const cBefore = `r${round}-c-before`;
      const sBefore = `r${round}-s-before`;
      client.send(encode(cBefore));
      server.send(encode(sBefore));
      expectedAtServer.push(cBefore);
      expectedAtClient.push(sBefore);

      const [nextClient, nextHost] = queuedPair();
      const accepted = serveResume(server, nextHost);
      const switching = client.switchLink(nextClient, 5_000);

      // Leave previous frames in flight while also sending during the switch.
      const cMid = `r${round}-c-mid`;
      const sMid = `r${round}-s-mid`;
      client.send(encode(cMid));
      server.send(encode(sMid));
      expectedAtServer.push(cMid);
      expectedAtClient.push(sMid);

      nextClient.drainAll();
      expect(await accepted).toBe(true);
      nextHost.drainAll();
      await switching;
      drainPair(nextClient, nextHost);
      drainPair(curClient, curHost);

      expect(curClient.closeCode).toBe(1000);
      expect(curClient.closeReason).toBe("switched to another link");

      const cAfter = `r${round}-c-after`;
      const sAfter = `r${round}-s-after`;
      client.send(encode(cAfter));
      server.send(encode(sAfter));
      expectedAtServer.push(cAfter);
      expectedAtClient.push(sAfter);
      drainPair(nextClient, nextHost);

      return runRound(round + 1, nextClient, nextHost);
    };

    await runRound(0, initialClient, initialHost);

    expect(boundLinks.length).toBe(6);
    expect(client.closed).toBe(false);
    expect(server.closed).toBe(false);
    expect(decodeAll(atClient)).toEqual(expectedAtClient);
    expect(decodeAll(atServer)).toEqual(expectedAtServer);
  });

  test("rejects switchLink when allowResume was not called, when detached, or when already switching", async () => {
    const plain = await established();
    const [unused1] = memoryLinkPair();
    await expect(plain.client.switchLink(unused1, 500)).rejects.toThrow("resume is not enabled");
    expect(unused1.closeCode).toBe(1000);
    expect(plain.client.closed).toBe(false);

    const { client, server, clientEnd, hostEnd } = await establishedQueued();
    const [firstNew, firstHost] = queuedPair();
    const [concurrentNew] = memoryLinkPair();
    const accepted = serveResume(server, firstHost);
    const firstSwitch = client.switchLink(firstNew, 5_000);
    await expect(client.switchLink(concurrentNew, 500)).rejects.toThrow("already in progress");
    expect(concurrentNew.closeCode).toBe(1000);

    firstNew.drainAll();
    expect(await accepted).toBe(true);
    firstHost.drainAll();
    await firstSwitch;
    drainPair(firstNew, firstHost);
    drainPair(clientEnd, hostEnd);

    expect(client.lost(new Error("dropped"))).toBe(true);
    const [whileDetached] = memoryLinkPair();
    await expect(client.switchLink(whileDetached, 500)).rejects.toThrow("not attached");
    expect(whileDetached.closeCode).toBe(1000);
  });
});
