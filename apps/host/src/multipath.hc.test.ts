import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { HcConnection } from "@doriface/client";
import { buildPairingUrl, generateX25519 } from "@doriface/crypto";
import { MESH_STATUS_DOC, parseMeshStatus } from "@doriface/protocol";
import type { MultipathPolicy, PathChangeEvent } from "@doriface/relay-client";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateToken } from "./auth.ts";
import { dial } from "./connect/dial.ts";
import { pipe } from "./connect/pipe.ts";
import { requestControl } from "./control.ts";
import { type Host, startHost } from "./host.ts";
import { openHcControl, spawnHcLink } from "./mesh/hc-machines.ts";
import { formatMeshStatus } from "./mesh/status-text.ts";
import { shellQuote } from "./mesh/via.ts";
import { loadHostIdentity } from "./state/host-keys.ts";
import { pendingFromWire } from "./state/pairing.ts";
import { FakeRelay } from "./testing/fake-relay.ts";
import { createHcSession, type HcSession } from "./testing/hc-session.ts";
import { ownMeshSession } from "./testing/mesh-session.ts";
import { RelayClientBridge } from "./testing/relay-client-bridge.ts";
import { RUN_MARK, runProcesses } from "./testing/run-cores.ts";

const CLI = join(import.meta.dir, "cli.ts");

setDefaultTimeout(60_000);

const FAST_POLICY: MultipathPolicy = {
  initialProbeDelayMs: 40,
  backoffMs: [100, 200],
  pingCount: 3,
  pingIntervalMs: 10,
  probeTimeoutMs: 2_000,
  switchTimeoutMs: 3_000,
  rttAdvantageMs: 5,
  fastDirectRttMs: 50,
};

interface RunningHost {
  readonly name: string;
  readonly dir: string;
  readonly session: HcSession;
  readonly relay: FakeRelay;
  readonly bridge: RelayClientBridge;
  readonly host: Host;
  readonly logged: readonly string[];
  logsUntil(done: () => boolean, timeoutMs?: number): Promise<void>;
}

const running: RunningHost[] = [];
const extraDirs: string[] = [];

afterAll(async () => {
  await Promise.all(running.map(({ bridge }) => bridge.stop()));
  await Promise.all(running.map(({ host }) => host.stop()));
  await Promise.all(running.flatMap(({ relay, session }) => [relay.stop(), session.dispose()]));
  const found = await runProcesses({ mark: process.env[RUN_MARK] ?? "", dir: tmpdir() });
  const left = found.filter((child) => running.some(({ dir }) => child.command.includes(dir)));
  for (const { dir } of running.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const dir of extraDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  expect(left.map((child) => child.pid)).toEqual([]);
});

function routeClients(url: string): WebSocket {
  const parsed = new URL(url);
  const [, , kind, hostId] = parsed.pathname.split("/");
  const target = kind === "client" ? running.find((entry) => entry.host.e2ee?.hostId === hostId) : undefined;
  if (target === undefined) return new WebSocket(url);
  const bridge = new URL(target.bridge.url);
  return new WebSocket(`ws://${bridge.host}${parsed.pathname}${parsed.search}`);
}

async function startMeshHost(name: string): Promise<RunningHost> {
  const dir = mkdtempSync(join(tmpdir(), `dh-mp-${name}-`));
  const session = await ownMeshSession(createHcSession(`mp-${name}`));
  const relay = new FakeRelay();
  const bridge = new RelayClientBridge(relay);
  const waiters = new Set<() => void>();
  const logged: string[] = [];
  const program = join(dir, "doriface-host");
  writeFileSync(program, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(CLI)} "$@"\n`);
  chmodSync(program, 0o700);
  const host = await startHost({
    meshProgram: program,
    listen: { hostname: "127.0.0.1", port: 0 },
    directListen: { hostname: "127.0.0.1", port: 0 },
    multipathPolicy: FAST_POLICY,
    token: generateToken(),
    hc: session.hc,
    session: session.name,
    env: session.env,
    stateDir: dir,
    relay: { url: relay.url, createSocket: routeClients },
    log: (line) => {
      logged.push(line);
      for (const waiter of waiters) waiter();
    },
  });
  const logsUntil = (done: () => boolean, timeoutMs = 15_000): Promise<void> => {
    if (done()) return Promise.resolve();
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const timer = setTimeout(() => {
      waiters.delete(check);
      reject(
        new Error(`timed out waiting for host ${name} log condition; recent logs:\n${logged.slice(-15).join("\n")}`),
      );
    }, timeoutMs);
    const check = (): void => {
      if (!done()) return;
      clearTimeout(timer);
      waiters.delete(check);
      resolve();
    };
    waiters.add(check);
    return promise;
  };
  const started: RunningHost = { name, dir, session, relay, bridge, host, logged, logsUntil };
  running.push(started);
  await relay.answers.next();
  return started;
}

async function joinMesh(joiner: RunningHost, inviter: RunningHost): Promise<void> {
  const offer = pendingFromWire(await requestControl(inviter.dir, { op: "mesh-pair", auto: true }));
  const identity = loadHostIdentity(inviter.dir);
  const link = buildPairingUrl({
    webOrigin: "https://doriface.example",
    hostId: identity.hostId,
    noiseStaticPub: identity.noise.publicKey,
    signPub: identity.sign.publicKey,
    linkSecret: offer.linkSecret,
    relayUrl: inviter.bridge.url,
    mesh: true,
  });
  await requestControl(joiner.dir, {
    op: "mesh-join",
    target: link,
    fingerprint: undefined,
    name: joiner.name,
    relay: undefined,
    yes: true,
  });
}

async function waitUntil(check: () => Promise<boolean>, what: string, timeoutMs = 15_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  const poll = async (): Promise<void> => {
    if (await check()) return;
    if (performance.now() >= deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
    return poll();
  };
  return poll();
}

interface PtyChannel {
  readonly id: string;
  sendLine(command: string): Promise<void>;
  waitFor(needle: string, timeoutMs?: number): Promise<void>;
  readonly output: () => string;
  readonly exited: () => boolean;
}

async function openPty(connection: HcConnection, machine?: string): Promise<PtyChannel> {
  const decoder = new TextDecoder();
  let buf = "";
  let exited = false;
  const waiters = new Set<() => void>();
  const created = await connection.call("terminal.run", {
    argv: ["/bin/sh"],
    ...(machine === undefined ? {} : { on: machine }),
  });
  const id = created.address;
  const stream = await connection.attach({ terminal: id, cols: 80, rows: 24 });
  stream.onData((bytes) => {
    buf += decoder.decode(bytes, { stream: true });
    for (const waiter of waiters) waiter();
  });
  stream.onClose(() => {
    exited = true;
    for (const waiter of waiters) waiter();
  });
  return {
    id,
    async sendLine(command: string): Promise<void> {
      stream.write(`${command}\r`);
    },
    waitFor(needle: string, timeoutMs = 10_000): Promise<void> {
      if (buf.includes(needle)) return Promise.resolve();
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const timer = setTimeout(() => {
        waiters.delete(check);
        reject(new Error(`timed out waiting for ${JSON.stringify(needle)} in PTY output: ${JSON.stringify(buf)}`));
      }, timeoutMs);
      const check = (): void => {
        if (buf.includes(needle)) {
          clearTimeout(timer);
          waiters.delete(check);
          resolve();
        } else if (exited) {
          clearTimeout(timer);
          waiters.delete(check);
          reject(new Error(`PTY exited before ${JSON.stringify(needle)} arrived`));
        }
      };
      waiters.add(check);
      return promise;
    },
    output: () => buf,
    exited: () => exited,
  };
}

describe("host multipath hot-switch and failover against real hc", () => {
  test("mesh host upgrades Relay -> Direct and fails back to Relay with zero PTY loss", async () => {
    const a = await startMeshHost("alpha");
    const b = await startMeshHost("beta");
    const bHostId = b.host.e2ee?.hostId;
    if (bHostId === undefined) throw new Error("beta has no e2ee endpoint");

    await joinMesh(b, a);
    await a.logsUntil(() => a.logged.some((line) => line.startsWith("mesh: added machine")), 55_000);

    // Wait until alpha's reconciler connects beta's mesh line on alpha's real hc core.
    const hcControl = await openHcControl({ hc: a.session.hc, session: a.session.name, env: a.session.env });
    try {
      let betaMachineName = "";
      await waitUntil(
        async () => {
          const list = await hcControl.machines.list();
          const found = list.find((entry) => entry.target.includes(bHostId) && entry.state === "connected");
          if (found === undefined) return false;
          betaMachineName = found.name;
          return true;
        },
        "alpha herdr machine connected to beta",
        30_000,
      );

      // Open a real remote PTY on beta through alpha's herdr core.
      const link = spawnHcLink({ hc: a.session.hc, session: a.session.name, env: a.session.env });
      const connection = await HcConnection.open(link);
      try {
        const pty = await openPty(connection, betaMachineName);
        await pty.sendLine("echo MESH_BEFORE_SWITCH");
        await pty.waitFor("MESH_BEFORE_SWITCH");

        // Wait for alpha's MultipathController to upgrade beta's line from relay -> direct (local).
        await a.logsUntil(() => a.logged.some((line) => line.includes("line switched to local")));

        const directStatus = parseMeshStatus(await requestControl(a.dir, { op: "mesh-status" }));
        if (directStatus === undefined) throw new Error("expected mesh status on alpha");
        const betaDirect = directStatus.members.find((member) => member.hostId === bHostId);
        expect(betaDirect?.transport).toBe("local");
        expect(typeof betaDirect?.directRttMs).toBe("number");
        expect(formatMeshStatus(directStatus)).toContain("direct (local)");

        // Verify the doriface-mesh status document on alpha's core also exposes transport.
        await a.host.meshStatusSettled();
        const docDirect = parseMeshStatus((await connection.call("doc.get", { name: MESH_STATUS_DOC })).value);
        expect(docDirect?.members.find((member) => member.hostId === bHostId)?.transport).toBe("local");

        // Verify continuous PTY traffic over Direct.
        await Promise.all([
          pty.sendLine("echo MESH_DIRECT_1"),
          pty.sendLine("echo MESH_DIRECT_2"),
          pty.sendLine("echo MESH_DIRECT_3"),
        ]);
        await Promise.all([pty.waitFor("MESH_DIRECT_1"), pty.waitFor("MESH_DIRECT_2"), pty.waitFor("MESH_DIRECT_3")]);

        // Stop beta's direct listener port: alpha must fail over back to Relay at 0 ms with zero PTY disruption.
        await b.host.stopDirect?.();
        const inFlight = [
          pty.sendLine("echo MESH_FAILOVER_1"),
          pty.sendLine("echo MESH_FAILOVER_2"),
          pty.sendLine("echo MESH_FAILOVER_3"),
        ];
        await Promise.all(inFlight);
        await a.logsUntil(() => a.logged.some((line) => line.includes("line switched to relay")));

        await pty.waitFor("MESH_FAILOVER_1");
        await pty.waitFor("MESH_FAILOVER_2");
        await pty.waitFor("MESH_FAILOVER_3");
        expect(pty.exited()).toBe(false);

        const relayStatus = parseMeshStatus(await requestControl(a.dir, { op: "mesh-status" }));
        if (relayStatus === undefined) throw new Error("expected mesh status on alpha after failover");
        const betaRelay = relayStatus.members.find((member) => member.hostId === bHostId);
        expect(betaRelay?.transport).toBe("relay");
        expect(formatMeshStatus(relayStatus)).toContain("via relay");

        // Verify transient endpoints were never persisted in mesh.json on either host.
        expect(readFileSync(join(a.dir, "mesh.json"), "utf8")).not.toContain('"endpoints"');
        expect(readFileSync(join(b.dir, "mesh.json"), "utf8")).not.toContain('"endpoints"');
      } finally {
        connection.close();
        link.close();
      }
    } finally {
      await hcControl.stop();
    }
  });

  test("doriface-host connect upgrades Relay -> Direct and fails back to Relay with zero data loss", async () => {
    const server = await startMeshHost("connect-target");
    const clientDir = mkdtempSync(join(tmpdir(), "dh-mp-connect-client-"));
    extraDirs.push(clientDir);

    const offer = pendingFromWire(await requestControl(server.dir, { op: "pair" }));
    const identity = loadHostIdentity(server.dir);

    const events: PathChangeEvent[] = [];
    const pathWaiters = new Set<() => void>();
    const waitForPath = (
      predicate: (event: PathChangeEvent) => boolean,
      timeoutMs = 10_000,
    ): Promise<PathChangeEvent> => {
      const existing = events.find(predicate);
      if (existing !== undefined) return Promise.resolve(existing);
      const { promise, resolve, reject } = Promise.withResolvers<PathChangeEvent>();
      const timer = setTimeout(() => {
        pathWaiters.delete(check);
        reject(new Error(`timed out waiting for connect path event; saw: ${JSON.stringify(events)}`));
      }, timeoutMs);
      const check = (): void => {
        const hit = events.find(predicate);
        if (hit === undefined) return;
        clearTimeout(timer);
        pathWaiters.delete(check);
        resolve(hit);
      };
      pathWaiters.add(check);
      return promise;
    };

    const dialed = await dial(
      {
        kind: "link",
        link: {
          hostId: identity.hostId,
          noiseStaticPub: identity.noise.publicKey,
          signPub: identity.sign.publicKey,
          linkSecret: offer.linkSecret,
          relayUrl: server.bridge.url,
        },
      },
      {
        stateDir: clientDir,
        device: generateX25519(),
        relayUrl: server.bridge.url,
        defaultRelayUrl: server.bridge.url,
        deviceName: "cli-test",
        multipathPolicy: FAST_POLICY,
        onPathChange: (event) => {
          events.push(event);
          for (const waiter of pathWaiters) waiter();
        },
        log: () => {},
      },
    );

    const connection = await HcConnection.open(dialed.secure);
    try {
      const pty = await openPty(connection);
      await pty.sendLine("echo CONNECT_RELAY_OK");
      await pty.waitFor("CONNECT_RELAY_OK");

      const upgraded = await waitForPath((event) => event.path === "direct");
      expect(upgraded.transport).toBe("local");

      await pty.sendLine("echo CONNECT_DIRECT_OK");
      await pty.waitFor("CONNECT_DIRECT_OK");

      await server.host.stopDirect?.();
      await pty.sendLine("echo CONNECT_FALLBACK_1");
      await pty.sendLine("echo CONNECT_FALLBACK_2");

      const fellBack = await waitForPath((event) => event.path === "relay");
      expect(fellBack.transport).toBe("relay");

      await pty.waitFor("CONNECT_FALLBACK_1");
      await pty.waitFor("CONNECT_FALLBACK_2");
      expect(pty.exited()).toBe(false);
    } finally {
      dialed.multipath?.stop();
      connection.close();
      dialed.secure.close();
    }

    // Also verify connect/pipe stays open across a Relay -> Direct switch using the saved hostId.
    const pipeEvents: PathChangeEvent[] = [];
    const pipeWaiters = new Set<() => void>();
    const waitPipePath = (predicate: (event: PathChangeEvent) => boolean): Promise<void> => {
      if (pipeEvents.some(predicate)) return Promise.resolve();
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const timer = setTimeout(() => {
        pipeWaiters.delete(check);
        reject(new Error(`timed out waiting for pipe path event; saw: ${JSON.stringify(pipeEvents)}`));
      }, 10_000);
      const check = (): void => {
        if (!pipeEvents.some(predicate)) return;
        clearTimeout(timer);
        pipeWaiters.delete(check);
        resolve();
      };
      pipeWaiters.add(check);
      return promise;
    };

    const target2 = await startMeshHost("connect-pipe");
    const offer2 = pendingFromWire(await requestControl(target2.dir, { op: "pair" }));
    const id2 = loadHostIdentity(target2.dir);
    const dialed2 = await dial(
      {
        kind: "link",
        link: {
          hostId: id2.hostId,
          noiseStaticPub: id2.noise.publicKey,
          signPub: id2.sign.publicKey,
          linkSecret: offer2.linkSecret,
          relayUrl: target2.bridge.url,
        },
      },
      {
        stateDir: clientDir,
        device: generateX25519(),
        relayUrl: target2.bridge.url,
        defaultRelayUrl: target2.bridge.url,
        deviceName: "cli-pipe-test",
        multipathPolicy: FAST_POLICY,
        onPathChange: (event) => {
          pipeEvents.push(event);
          for (const waiter of pipeWaiters) waiter();
        },
        log: () => {},
      },
    );

    const queue: (Uint8Array | null)[] = [];
    let nextInput: (() => void) | undefined;
    const pushInput = (chunk: Uint8Array | null): void => {
      queue.push(chunk);
      nextInput?.();
      nextInput = undefined;
    };
    const input: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator]() {
        const readNext = async (): Promise<IteratorResult<Uint8Array>> => {
          if (queue.length === 0) {
            await new Promise<void>((resolve) => {
              nextInput = resolve;
            });
            return readNext();
          }
          const item = queue.shift() ?? null;
          return item === null ? { done: true, value: undefined } : { done: false, value: item };
        };
        return { next: readNext };
      },
    };
    let stdout = "";
    const outWaiters = new Set<() => void>();
    const waitOut = (needle: string): Promise<void> => {
      if (stdout.includes(needle)) return Promise.resolve();
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const timer = setTimeout(() => {
        outWaiters.delete(check);
        reject(new Error(`timed out waiting for ${needle} in pipe output: ${stdout}`));
      }, 10_000);
      const check = (): void => {
        if (!stdout.includes(needle)) return;
        clearTimeout(timer);
        outWaiters.delete(check);
        resolve();
      };
      outWaiters.add(check);
      return promise;
    };
    const decoder = new TextDecoder();
    const piped = pipe({
      secure: dialed2.secure,
      held: dialed2.held,
      link: dialed2.link,
      input,
      output: {
        write(bytes) {
          stdout += decoder.decode(bytes, { stream: true });
          for (const waiter of outWaiters) waiter();
          return true;
        },
        drained: () => Promise.resolve(),
      },
    });
    try {
      pushInput(new TextEncoder().encode('{"jsonrpc":"2.0","id":1,"method":"hello","params":{"version":1}}\n'));
      await waitOut('"id":1');
      await waitPipePath((event) => event.path === "direct");
      await target2.host.stopDirect?.();
      await waitPipePath((event) => event.path === "relay");
      pushInput(null);
      expect(await piped).toBeUndefined();
    } finally {
      dialed2.multipath?.stop();
    }
  });
});
