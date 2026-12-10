import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { releasePublicKey, verifyRelease } from "../../../packages/crypto/src/release.ts";
import {
  connectRelayClient,
  ed25519Signer,
  generateSigningKey,
  lookupPairSlot,
  PassBook,
  relayOriginOf,
  type SessionLink,
  Uplink,
} from "../../../packages/relay-client/src/index.ts";
import {
  MemoryInstallIdStore,
  MemoryTelemetryQueue,
  TelemetryClient,
  type TelemetryPreferences,
} from "../../../packages/telemetry/src/index.ts";
import { stampInstallScript, writeSignedReleaseArtifacts } from "../scripts/build-release.ts";
import { parseSelfhostConfig } from "./config.ts";
import { createStandaloneRelay, parseRelayConfig } from "./relay-contract.ts";
import { createSelfhostServer } from "./server.ts";

const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");

const cleanups: (() => void)[] = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

describe("selfhost single-port end-to-end integration with real @doriface/relay", () => {
  test("runs Relay uplink/pairing/forwarding, Telemetry register/logs/forget, and Distribution /install.sh on one port without interference", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dori-selfhost-e2e-"));
    const releasesDir = join(dir, "releases");
    const webDir = join(dir, "web");
    const landingDir = join(dir, "landing");
    const version = "0.1.47";
    const statsToken = "e2e-stats-secret";

    mkdirSync(join(releasesDir, "releases", `v${version}`), { recursive: true });
    mkdirSync(webDir, { recursive: true });
    mkdirSync(join(landingDir, "privacy"), { recursive: true });

    writeFileSync(join(webDir, "index.html"), "<!doctype html><html><body>Doriterm Single Port</body></html>");
    writeFileSync(join(landingDir, "privacy", "index.html"), "<html><body>Selfhost Privacy</body></html>");

    const signingSecret = new Uint8Array(randomBytes(32));
    const signingPublic = releasePublicKey(signingSecret);
    writeFileSync(join(releasesDir, "releases", `v${version}`, "doriface-host-linux-x64"), "host-binary-payload");
    const stampedInstall = stampInstallScript(
      `#!/bin/sh\nGET_ORIGIN="\${DORIFACE_GET_ORIGIN:-https://get.doriterm.com}"\nrelease="__DORIFACE_RELEASE__"\necho "$release $GET_ORIGIN"\n`,
      version,
      "https://dori.ninehills.tech",
    );
    writeFileSync(join(releasesDir, "releases", `v${version}`, "install.sh"), stampedInstall);
    writeFileSync(join(releasesDir, "install.sh"), stampedInstall);
    writeSignedReleaseArtifacts({
      releasesRoot: releasesDir,
      version,
      channel: "stable",
      origin: "https://dori.ninehills.tech",
      secretKey: signingSecret,
    });

    const config = parseSelfhostConfig({
      SELFHOST_HOST: "127.0.0.1",
      SELFHOST_PORT: "0",
      SELFHOST_ORIGIN: "https://dori.ninehills.tech",
      SELFHOST_DATA_DIR: dir,
      SELFHOST_RELEASES_DIR: releasesDir,
      SELFHOST_WEB_DIR: webDir,
      SELFHOST_LANDING_DIR: landingDir,
      STATS_TOKEN: statsToken,
    });

    // Empty relayOrigin lets the relay match the ephemeral test port origin from req.url.
    const relay = createStandaloneRelay({
      relayOrigin: "",
      dbPath: config.relayDbPath,
      config: parseRelayConfig({
        COUNTS_SYNC: "1",
        RELAY_STATS_TOKEN: statsToken,
      }),
    });

    const running = createSelfhostServer({ config, relay });
    cleanups.push(() => {
      running.close();
      rmSync(dir, { recursive: true, force: true });
    });

    // 1. Unified /healthz + subsystem health endpoints.
    const healthResp = await fetch(`${running.url}/healthz`);
    expect(healthResp.status).toBe(200);
    expect(await healthResp.json()).toEqual({
      ok: true,
      service: "doriface-web",
      version: "0.0.0",
      passes: "on",
      kid: 1,
      accepted: [1],
    });
    expect((await fetch(`${running.url}/healthz/relay`)).status).toBe(200);
    expect((await fetch(`${running.url}/healthz/telemetry`)).status).toBe(200);
    expect((await fetch(`${running.url}/healthz/get`)).status).toBe(200);

    // 2. Real Host Uplink WebSocket authentication + Relay Pass issuance on the single port.
    const hostSecretKey = generateSigningKey();
    const signer = ed25519Signer(hostSecretKey);
    const passBook = await PassBook.create({
      secretKey: hostSecretKey,
      store: { load: () => new Map(), save: () => {} },
    });

    const incomingSessions: SessionLink[] = [];
    let waitingSession: ((session: SessionLink) => void) | undefined;
    const nextSession = (): Promise<SessionLink> => {
      const queued = incomingSessions.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      return new Promise((resolve) => {
        waitingSession = resolve;
      });
    };

    const answered = Promise.withResolvers<void>();
    const passReceived = Promise.withResolvers<void>();
    passBook.onPass(() => passReceived.resolve());

    const uplink = await Uplink.start({
      relayUrl: running.url,
      signer,
      proofs: passBook,
      batch: true,
      onState: (state) => {
        if (state.state === "answered") answered.resolve();
      },
      onSession: (session) => {
        if (waitingSession !== undefined) {
          const cb = waitingSession;
          waitingSession = undefined;
          cb(session);
        } else {
          incomingSessions.push(session);
        }
      },
    });
    cleanups.push(() => uplink.stop());
    await answered.promise;
    await passReceived.promise;

    // 3. Pairing slot register + HTTP lookup + Client WebSocket session bidirectional forwarding.
    const noisePub = crypto.getRandomValues(new Uint8Array(32));
    const expiresAt = Date.now() + 10 * 60 * 1000;
    expect(await uplink.registerPairSlot("CD7", noisePub, expiresAt)).toBe("registered");

    const pairRecord = await lookupPairSlot({
      relayUrl: running.url,
      code: "CD70 0000",
      fetch: (target) => fetch(target, { headers: { "cf-connecting-ip": "198.51.100.11" } }),
    });
    expect(pairRecord?.hostId).toBe(uplink.hostId);
    expect(pairRecord?.noiseStaticPub).toEqual(noisePub);

    expect(passBook.presents(relayOriginOf(running.url))).toBe(true);
    const clientLink = await connectRelayClient({
      relayUrl: running.url,
      hostId: uplink.hostId,
      proofs: passBook,
      bestOf: 1,
    });
    cleanups.push(() => clientLink.close());

    const hostSession = await nextSession();
    const receivedByHost = new Promise<Uint8Array>((resolve) => hostSession.onData(resolve));
    const receivedByClient = new Promise<Uint8Array>((resolve) => clientLink.onData(resolve));
    const upPayload = new TextEncoder().encode("hello-from-client-over-selfhost");
    const downPayload = new TextEncoder().encode("hello-from-host-over-selfhost");
    clientLink.send(upPayload);
    await hostSession.send(downPayload);
    expect(await receivedByHost).toEqual(upPayload);
    expect(await receivedByClient).toEqual(downPayload);

    // Relay stats endpoint verifies exact forwarded byte counts.
    const relayStatsResp = await fetch(`${running.url}/stats/relay`, {
      headers: { Authorization: `Bearer ${statsToken}` },
    });
    expect(relayStatsResp.status).toBe(200);
    const relayStats = (await relayStatsResp.json()) as {
      readonly days: readonly {
        readonly bucket: string;
        readonly toHostBytes: number;
        readonly toClientBytes: number;
      }[];
    };
    const productStats = relayStats.days.find((row) => row.bucket === "");
    expect(productStats?.toHostBytes).toBe(upPayload.byteLength);
    expect(productStats?.toClientBytes).toBe(downPayload.byteLength);

    // 4. Telemetry register -> logs -> stats -> forget on the exact same port while relay is live.
    const installIdStore = new MemoryInstallIdStore();
    const queue = new MemoryTelemetryQueue();
    let prefs: TelemetryPreferences = { consent: "accepted", analyticsEnabled: true, crashReportingEnabled: false };
    const telemetryClient = new TelemetryClient({
      surface: "host",
      serviceVersion: version,
      osType: "linux",
      hostArch: "amd64",
      env: {},
      featureEnabled: true,
      endpoint: running.url,
      installIdStore,
      queue,
      preferencesStore: {
        read: () => prefs,
        write: (next) => {
          prefs = next;
        },
      },
      hashInstallId: sha256Hex,
    });

    expect(
      telemetryClient.track("omo.doriterm_host_started", {
        "omo.launch_mode": "service",
        "omo.mesh_enabled": true,
        "omo.paired_devices_count": 1,
      }).kind,
    ).toBe("queued");
    expect(await telemetryClient.flush()).toEqual({ kind: "flushed", sent: 1, remaining: 0 });

    const telemetryStatsResp = await fetch(`${running.url}/stats/telemetry`, {
      headers: { Authorization: `Bearer ${statsToken}` },
    });
    expect(telemetryStatsResp.status).toBe(200);
    expect(((await telemetryStatsResp.json()) as { totalEvents: number }).totalEvents).toBe(1);

    const forgetOutcome = await telemetryClient.forget();
    expect(forgetOutcome.kind).toBe("forgotten");

    const telemetryDb = new Database(config.telemetryDbPath, { readonly: true });
    try {
      expect(telemetryDb.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM events").get()?.count).toBe(0);
      expect(telemetryDb.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM registrations").get()?.count).toBe(
        0,
      );
    } finally {
      telemetryDb.close();
    }

    // 5. Distribution /install.sh, root UA split, Ed25519 signature verification, and Web SPA on the same port.
    const installResp = await fetch(`${running.url}/install.sh`);
    expect(installResp.status).toBe(200);
    expect(installResp.headers.get("cache-control")).toBe("no-cache");
    expect(await installResp.text()).toContain(`release="v${version}"`);

    const curlRoot = await fetch(`${running.url}/`, { headers: { "User-Agent": "curl/8.6.0", Accept: "*/*" } });
    expect(curlRoot.status).toBe(200);
    expect(curlRoot.headers.get("vary")).toBe("User-Agent, Accept");
    expect(await curlRoot.text()).toContain(`release="v${version}"`);

    const webRoot = await fetch(`${running.url}/`, {
      headers: { "User-Agent": "Mozilla/5.0", Accept: "text/html" },
    });
    expect(webRoot.status).toBe(200);
    expect(await webRoot.text()).toContain("Doriterm Single Port");

    const sumsBytes = new Uint8Array(await (await fetch(`${running.url}/v/${version}/SHA256SUMS.txt`)).arrayBuffer());
    const sumsSig = await (await fetch(`${running.url}/v/${version}/SHA256SUMS.txt.sig`)).text();
    expect(verifyRelease(sumsBytes, sumsSig, [signingPublic])).toBe(true);

    const dlStatsResp = await fetch(`${running.url}/stats/downloads`);
    expect(dlStatsResp.status).toBe(200);
    expect(((await dlStatsResp.json()) as { downloads: number }).downloads).toBeGreaterThanOrEqual(3);

    // Verify the live relay session still forwards traffic cleanly after all HTTP subsystem requests.
    const secondCheck = new Promise<Uint8Array>((resolve) => hostSession.onData(resolve));
    const ping2 = new TextEncoder().encode("still-connected-after-http");
    clientLink.send(ping2);
    expect(await secondCheck).toEqual(ping2);
  });
});
