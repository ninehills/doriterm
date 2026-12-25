import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateX25519, rawStaticKey } from "@doriface/crypto";
import { startHost, type Host } from "@doriface/host";
import { createHcSession, FakeRelay, type HcSession, RelayClientBridge } from "@doriface/host/testing";
import type { MachineView, MeshMemberStatus } from "@doriface/protocol";
import type { MultipathPolicy } from "@doriface/relay-client";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { machineRows } from "../devices/devices-model.ts";
import { DetailPanel } from "../devices/map-detail.tsx";
import { mapCounts, mapItems } from "../devices/map-model.ts";
import { MemberRow } from "../mesh/mesh-rows.tsx";
import { type PairingOffer, parsePairingFragment } from "../pair/fragment.ts";
import { pairAndRemember, type RememberedHost } from "../pair/handshake.ts";
import { AddedMachine } from "../settings/machines-section.tsx";
import { MeshMachineList } from "../settings/mesh-device.tsx";
import { memoryStore } from "../storage/idb.ts";
import type { MachineEntry } from "../roster/machine-entries.ts";
import { SessionPlace } from "../workspace/phone-session-sheet.tsx";
import { ConnectionPathItem } from "../workspace/reconnect-status.tsx";
import { RouteChip } from "../workspace/route-chip.tsx";
import { connect } from "./connect.ts";
import { installShellForwarder } from "./direct-forward.test-support.ts";
import { openForwardedSocket } from "./direct-forward.ts";
import { DEFAULT_SETTINGS, type ConnectionSettings } from "./settings.ts";
import { ConnectionStore, type ConnectionState } from "./store.ts";
import { SuitePins } from "./suite-pins.ts";

const CLI = join(import.meta.dir, "..", "..", "..", "host", "src", "cli.ts");
const stateDir = mkdtempSync(join(tmpdir(), "dw-multipath-ui-"));
const device = rawStaticKey(generateX25519());
const deps = { loadDeviceKey: () => Promise.resolve(device), pins: new SuitePins(memoryStore()) };

const FAST_POLICY: MultipathPolicy = {
  initialProbeDelayMs: 20,
  backoffMs: [40, 80],
  pingCount: 3,
  pingIntervalMs: 10,
  probeTimeoutMs: 2_000,
  switchTimeoutMs: 2_000,
  rttAdvantageMs: 5,
  fastDirectRttMs: 500,
};

let relay: FakeRelay;
let bridge: RelayClientBridge;
let hc: HcSession;
let host: Host;
let saved: RememberedHost;
let lanUrl: string;

async function newOffer(): Promise<{ readonly link: PairingOffer; readonly code: string }> {
  const args = ["pair", "--no-qr", "--web-origin", "https://web.example", "--state-dir", stateDir];
  const proc = Bun.spawn([process.execPath, CLI, ...args], { stdout: "pipe", stderr: "pipe" });
  const stdout = await new Response(proc.stdout).text();
  const url = stdout.split("\n").find((line) => line.startsWith("https://web.example/pair#"));
  const code = /^code\s+(\S{4}) (\S{4})/m.exec(stdout);
  const parsed = parsePairingFragment(new URL(url ?? "https://x").hash);
  if ((await proc.exited) !== 0 || code === null || !parsed.ok) throw new Error(`pair failed: ${stdout}`);
  return { link: { ...parsed.offer, relayUrl: bridge.url }, code: `${code[1]}${code[2]}` };
}

function waitForState(
  store: ConnectionStore,
  match: (state: ConnectionState) => boolean,
  timeoutMs = 10_000,
): Promise<ConnectionState> {
  if (match(store.state)) return Promise.resolve(store.state);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`timed out waiting for store state (last phase=${store.state.phase})`));
    }, timeoutMs);
    const stop = store.subscribe(() => {
      if (match(store.state)) {
        clearTimeout(timer);
        stop();
        resolve(store.state);
      }
    });
  });
}

function settingsForHost(directUrl = ""): ConnectionSettings {
  return { ...DEFAULT_SETTINGS, ...saved, mode: "relay", relayUrl: bridge.url, directUrl };
}

beforeAll(async () => {
  relay = new FakeRelay();
  bridge = new RelayClientBridge(relay);
  hc = createHcSession("doriface-web-multipath-ui");
  host = await startHost({
    listen: { hostname: "127.0.0.1", port: 0 },
    lanListen: { hostname: "127.0.0.1", port: 0 },
    token: "web-multipath-ui-token-web-multipath-ui-token",
    hc: hc.hc,
    session: hc.name,
    env: hc.env,
    stateDir,
    relay: { url: relay.url },
    log: () => {},
  });
  await relay.answers.next();
  lanUrl = host.e2ee?.lanUrls[0] ?? "";
  if (lanUrl === "") throw new Error("host with lanListen reported no lanUrls");
  const { link } = await newOffer();
  const remembered: RememberedHost[] = [];
  await pairAndRemember(link, "desktop", (entry) => remembered.push(entry), deps);
  const first = remembered[0];
  if (first === undefined) throw new Error("pairing saved nothing");
  saved = first;
}, 60_000);

afterAll(async () => {
  await host.stop();
  await bridge.stop();
  await relay.stop();
  await hc.dispose();
  rmSync(stateDir, { recursive: true, force: true });
});

describe("Desktop ConnectionStore multipath hot-switch and UI rendering", () => {
  test("Desktop shell connects via Relay, hot-switches to Direct, falls back to Relay on drop, and drives UI", async () => {
    const shell = installShellForwarder();
    const openedDirectSockets: WebSocket[] = [];
    const store = new ConnectionStore(
      settingsForHost(""),
      (settings, signal, _ignored, options) => connect({ ...settings, relayUrl: bridge.url }, signal, deps, options),
      () => undefined,
      {},
      () => performance.now(),
      undefined,
      Math.random,
      {
        policy: FAST_POLICY,
        openDirect: async (target, signal) => {
          const ws = await openForwardedSocket(target, signal);
          openedDirectSockets.push(ws);
          return ws;
        },
      },
    );
    try {
      store.start();

      // 1. Opens immediately on Relay (0 blocking).
      const initial = await waitForState(store, (s) => s.phase === "open");
      expect(initial.phase).toBe("open");
      if (initial.phase !== "open") throw new Error("expected open");
      const sameConnection = initial.connection;
      expect(initial.path).toBe("relay");
      const relayBar = renderToStaticMarkup(<ConnectionPathItem state={initial} rttMs={42} />);
      expect(relayBar).toContain('data-connection-path="relay"');
      expect(relayBar).toContain("Relay");
      expect(relayBar).toContain("Relay · 42 ms");

      // 2. Automatically discovers lanUrls from handshake, probes 3x ping/pong, and hot-switches to Direct.
      const switched = await waitForState(store, (s) => s.phase === "open" && s.path === "direct");
      if (switched.phase !== "open") throw new Error("expected open");
      expect(switched.connection).toBe(sameConnection);
      expect(switched.directKind).toBe("local");
      expect(switched.directRttMs).toBeGreaterThanOrEqual(1);
      expect(shell.targets).toContain(lanUrl);

      // Live hc RPC works seamlessly over the switched Direct link.
      const listed = await switched.connection.call("machine.list");
      expect(Array.isArray(listed.machines)).toBe(true);

      // UI reflects the live direct state.
      const directBar = renderToStaticMarkup(<ConnectionPathItem state={switched} />);
      expect(directBar).toContain('data-connection-path="direct"');
      expect(directBar).toContain("Local");
      const directList = renderToStaticMarkup(
        <MeshMachineList
          entries={[
            {
              target: { hostId: saved.hostId, hostName: "studio", hostKey: saved.hostKey, directUrl: "" },
              state: switched,
            },
          ]}
          ownComputer={undefined}
          retry={() => undefined}
        />,
      );
      expect(directList).toContain("Online · Local");
      expect(directList).not.toContain("Online · Relay");

      // 3. Abrupt drop on Direct triggers 0 ms fallback to Relay on the same HcConnection.
      // Close with 4408 (idle/abnormal error code) so DirectSocketLink fires an error and detaches the session.
      const activeWs = openedDirectSockets.at(-1);
      if (activeWs === undefined) throw new Error("expected a direct WebSocket");
      activeWs.close(4408, "simulated drop");

      const fellBack = await waitForState(store, (s) => s.phase === "open" && s.path === "relay");
      if (fellBack.phase !== "open") throw new Error("expected open");
      expect(fellBack.connection).toBe(sameConnection);
      expect(fellBack.directKind).toBeUndefined();

      // Live hc RPC continues on the exact same HcConnection after Relay fallback.
      const listedAfterFallback = await fellBack.connection.call("machine.list");
      expect(Array.isArray(listedAfterFallback.machines)).toBe(true);

      const fallbackBar = renderToStaticMarkup(<ConnectionPathItem state={fellBack} />);
      expect(fallbackBar).toContain('data-connection-path="relay"');
      expect(fallbackBar).toContain("Relay");
    } finally {
      store.stop();
      shell.restore();
    }
  });

  test("regular browser without forwarder stays Relay-only and displays Relay", async () => {
    const store = new ConnectionStore(
      settingsForHost(lanUrl),
      (settings, signal, _ignored, options) => connect({ ...settings, relayUrl: bridge.url }, signal, deps, options),
      () => undefined,
      {},
      () => performance.now(),
      undefined,
      Math.random,
      { policy: FAST_POLICY },
    );
    try {
      store.start();
      const open = await waitForState(store, (s) => s.phase === "open");
      if (open.phase !== "open") throw new Error("expected open");
      expect(open.path).toBe("relay");
      expect(open.directKind).toBeUndefined();

      // Calling retryNow() / triggerProbe still does not switch in a browser.
      const listed = await open.connection.call("machine.list");
      expect(Array.isArray(listed.machines)).toBe(true);
      expect(store.state.phase === "open" ? store.state.path : "").toBe("relay");

      const html = renderToStaticMarkup(<ConnectionPathItem state={open} rttMs={38} />);
      expect(html).toContain('data-connection-path="relay"');
      expect(html).toContain("Relay");
      expect(html).toContain("Relay · 38 ms");
    } finally {
      store.stop();
    }
  });
});

describe("Transport display across status bar, phone header, settings, and devices map (no raw IPs)", () => {
  const fakeConnection = {
    call: async () => ({}),
  } as unknown as Extract<ConnectionState, { readonly phase: "open" }>["connection"];

  test("ConnectionPathItem shows Local, Direct (Tailscale/LAN), Relay, and two-hop Mesh remote paths", () => {
    const loopbackHtml = renderToStaticMarkup(
      <ConnectionPathItem state={{ phase: "open", connection: fakeConnection, path: "loopback" }} rttMs={1} />,
    );
    expect(loopbackHtml).toContain('data-connection-path="loopback"');
    expect(loopbackHtml).toContain("Local");
    expect(loopbackHtml).toContain("Local · 1 ms");

    const tailscaleHtml = renderToStaticMarkup(
      <ConnectionPathItem
        state={{
          phase: "open",
          connection: fakeConnection,
          path: "direct",
          directKind: "tailscale",
          directRttMs: 4,
        }}
      />,
    );
    expect(tailscaleHtml).toContain('data-connection-path="direct"');
    expect(tailscaleHtml).toContain("Direct");
    expect(tailscaleHtml).toContain("Direct (Tailscale) · 4 ms");

    const twoHopHtml = renderToStaticMarkup(
      <ConnectionPathItem
        state={{ phase: "open", connection: fakeConnection, path: "loopback" }}
        rttMs={1}
        remoteHop={{ hostName: "macbook", machineName: "build-box", transport: "tailscale", rttMs: 4 }}
      />,
    );
    expect(twoHopHtml).toContain('data-connection-path="direct"');
    expect(twoHopHtml).toContain("Local · Direct (Tailscale)");
    expect(twoHopHtml).toContain(
      "This device → macbook: Local · 1 ms · macbook → build-box: Direct (Tailscale) · 4 ms",
    );
  });

  test("RouteChip and PhoneSessionSheet show Local, Direct (LAN), and Relay cleanly", () => {
    const chip = renderToStaticMarkup(
      <RouteChip
        state={{ phase: "open", connection: fakeConnection, path: "direct", directKind: "lan", directRttMs: 2 }}
      />,
    );
    expect(chip).toContain('data-route-chip="direct"');
    expect(chip).toContain("Direct");
    expect(chip).toContain("Direct (LAN) · 2 ms");

    const place = renderToStaticMarkup(
      <SessionPlace where="work · studio" dir="/repo" transport="Direct (Tailscale) · 4 ms" />,
    );
    expect(place).toContain("Direct (Tailscale) · 4 ms");
  });

  test("Settings Machines and Mesh rows display real transport without hardcoded Relay or raw IPs", () => {
    const view: MachineView = {
      host: "build-box.local",
      id: "core-build",
      name: "build-box",
      state: "connected",
      target: "doriface-host connect --mesh aaaaaaaaaaaaaaaaaaaaaaaaaq",
      via: true,
      version: "0.1.22",
    };
    const addedHtml = renderToStaticMarkup(
      <AddedMachine
        view={view}
        now={1_800_000_000_000}
        onRetry={async () => undefined}
        onRemove={async () => undefined}
        transport="tailscale"
        directRttMs={4}
      />,
    );
    expect(addedHtml).toContain("Connected");
    expect(addedHtml).toContain("Direct (Tailscale) · 4 ms");

    const meshListHtml = renderToStaticMarkup(
      <MeshMachineList
        entries={[
          {
            target: { hostId: "h1", hostName: "studio", hostKey: "", directUrl: "" },
            state: { phase: "open", connection: fakeConnection, path: "direct", directKind: "lan", directRttMs: 2 },
          },
          {
            target: { hostId: "h2", hostName: "cloud", hostKey: "", directUrl: "" },
            state: { phase: "open", connection: fakeConnection, path: "relay" },
          },
        ]}
        ownComputer={undefined}
        retry={() => undefined}
      />,
    );
    expect(meshListHtml).toContain("Online · Direct (LAN) · 2 ms");
    expect(meshListHtml).toContain("Online · Relay");

    const member: MeshMemberStatus = {
      hostId: "h1",
      name: "build-box",
      localName: "build-box",
      fingerprint: "ABCD",
      admittedBy: null,
      overCap: false,
      line: "connected",
      lineReason: null,
      helloCoreId: "c1",
      replacedMachine: null,
      presence: true,
      lastSync: null,
      owed: 0,
      gate: null,
      witnessPool: ["h2"],
      witnessAsk: null,
      unreachableSince: null,
      revokeSuggested: false,
      transport: "tailscale",
      directRttMs: 5,
    };
    const memberHtml = renderToStaticMarkup(<MemberRow member={member} nameOf={(id) => id} now={1_800_000_000_000} />);
    expect(memberHtml).toContain("Direct (Tailscale) · 5 ms");
  });

  test("DevicesMap model and RouteTrace light up direct links and direct counts from member.transport", () => {
    const entries: MachineEntry[] = [
      { id: "local", core: "c0", name: "macbook", local: true, state: "connected", first: undefined },
      { id: "machine:build-box", core: "c1", name: "build-box", local: false, state: "connected", first: undefined },
      { id: "machine:cloud", core: "c2", name: "cloud", local: false, state: "connected", first: undefined },
    ];
    const views: MachineView[] = [
      {
        name: "build-box",
        state: "connected",
        host: "build-box",
        id: "c1",
        target: "doriface-host connect --mesh aaaaaaaaaaaaaaaaaaaaaaaaaq",
        via: true,
        version: "0.1.22",
      },
      {
        name: "cloud",
        state: "connected",
        host: "cloud",
        id: "c2",
        target: "doriface-host connect --mesh bbbbbbbbbbbbbbbbbbbbbbbbbq",
        via: true,
        version: "0.1.22",
      },
    ];
    const rows = machineRows(
      entries,
      views,
      new Map(),
      1_800_000_000_000,
      () => ({ v: 1, os: "linux", arch: "x86_64" }),
      null,
      (machine) => {
        if (machine === null) return { transport: "local" };
        if (machine === "build-box") return { transport: "tailscale", rttMs: 4 };
        return { transport: "relay" };
      },
    );
    expect(rows[0]?.route).toBe("local");
    expect(rows[1]?.route).toBe("direct");
    expect(rows[1]?.directKind).toBe("tailscale");
    expect(rows[1]?.subline).toContain("direct (Tailscale) · 4 ms");
    expect(rows[2]?.route).toBe("relay");

    const items = mapItems(rows, []);
    expect(items.map((item) => item.path)).toEqual(["local", "direct", "relay"]);
    expect(mapCounts(items)).toEqual({ sealed: 1, direct: 1, terminals: 0 });

    const buildRow = rows[1];
    if (buildRow === undefined) throw new Error("expected build-box row");
    const detailHtml = renderToStaticMarkup(
      <DetailPanel
        subject={{ kind: "machine", row: buildRow }}
        actions={{ addMachine: () => undefined, revoke: () => undefined, disconnect: null }}
      />,
    );
    expect(detailHtml).toContain("Direct (Tailscale)");
    expect(detailHtml).toContain("end-to-end encrypted · 4 ms");
    expect(detailHtml).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
  });
});
