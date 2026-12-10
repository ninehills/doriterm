import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildOtlpResource,
  encodeOtlpLogsJson,
  MemoryInstallIdStore,
  MemoryTelemetryQueue,
  TelemetryClient,
} from "../../../packages/telemetry/src/index.ts";
import { parseSelfhostConfig } from "./config.ts";
import { type RunningSelfhostServer, startSelfhostServer } from "./server.ts";
import { MAX_OTLP_BODY_BYTES } from "./telemetry.ts";

const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");

interface TelemetryHarness {
  readonly dir: string;
  readonly dbPath: string;
  readonly running: RunningSelfhostServer;
}

const active: TelemetryHarness[] = [];

function startHarness(statsToken?: string): TelemetryHarness {
  const dir = mkdtempSync(join(tmpdir(), "dori-selfhost-telemetry-"));
  const dbPath = join(dir, "telemetry.sqlite");
  const config = parseSelfhostConfig({
    SELFHOST_HOST: "127.0.0.1",
    SELFHOST_PORT: "0",
    SELFHOST_ORIGIN: "https://dori.ninehills.tech",
    SELFHOST_DATA_DIR: dir,
    SELFHOST_RELEASES_DIR: join(dir, "releases"),
    SELFHOST_WEB_DIR: join(dir, "web"),
    SELFHOST_LANDING_DIR: join(dir, "landing"),
    TELEMETRY_DB_PATH: dbPath,
    ...(statsToken === undefined ? {} : { STATS_TOKEN: statsToken }),
  });
  const running = startSelfhostServer({ config });
  const harness = { dir, dbPath, running };
  active.push(harness);
  return harness;
}

afterEach(() => {
  while (active.length > 0) {
    const item = active.pop();
    if (item === undefined) continue;
    item.running.close();
    rmSync(item.dir, { recursive: true, force: true });
  }
});

describe("selfhost OTLP telemetry collector", () => {
  test("runs full register -> track/flush -> stats -> forget physical deletion loop with real TelemetryClient", async () => {
    const token = "secret-stats-token-123";
    const { running, dbPath } = startHarness(token);

    const installIdStore = new MemoryInstallIdStore();
    const queue = new MemoryTelemetryQueue();
    let prefs = { consent: "accepted" as const, analyticsEnabled: true, crashReportingEnabled: false };
    const preferencesStore = {
      read: () => prefs,
      write: (next: typeof prefs) => {
        prefs = next;
      },
    };

    const client = new TelemetryClient({
      surface: "host",
      serviceVersion: "0.1.47",
      osType: "linux",
      hostArch: "amd64",
      env: {},
      featureEnabled: true,
      endpoint: running.url,
      installIdStore,
      queue,
      preferencesStore,
      hashInstallId: sha256Hex,
    });

    const tracked = client.track("omo.doriterm_host_started", {
      "omo.launch_mode": "service",
      "omo.mesh_enabled": true,
      "omo.paired_devices_count": 2,
    });
    expect(tracked.kind).toBe("queued");

    const flushed = await client.flush();
    expect(flushed).toEqual({ kind: "flushed", sent: 1, remaining: 0 });

    const statsDenied = await fetch(`${running.url}/stats/telemetry`);
    expect(statsDenied.status).toBe(404);
    const statsWrong = await fetch(`${running.url}/stats/telemetry`, {
      headers: { Authorization: "Bearer wrong-token" },
    });
    expect(statsWrong.status).toBe(404);

    const statsOk = await fetch(`${running.url}/stats/telemetry`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(statsOk.status).toBe(200);
    const stats = (await statsOk.json()) as {
      registrations: number;
      totalEvents: number;
      byEvent: Record<string, number>;
      bySurface: Record<string, number>;
    };
    expect(stats.registrations).toBe(1);
    expect(stats.totalEvents).toBe(1);
    expect(stats.byEvent["omo.doriterm_host_started"]).toBe(1);
    expect(stats.bySurface["host"]).toBe(1);

    const forgetResult = await client.forget();
    expect(forgetResult.kind).toBe("forgotten");
    if (forgetResult.kind === "forgotten") {
      expect(forgetResult.remoteScheduled).toBe(true);
      expect(forgetResult.deadlineDays).toBe(30);
    }

    const db = new Database(dbPath, { readonly: true });
    try {
      const regCount = db.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM registrations").get()?.count;
      const eventCount = db.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM events").get()?.count;
      expect(regCount).toBe(0);
      expect(eventCount).toBe(0);
    } finally {
      db.close();
    }
  });

  test("rejects unauthenticated, oversized, and schema-invalid OTLP batches, and supports partialSuccess", async () => {
    const { running } = startHarness();

    const statsUnconfigured = await fetch(`${running.url}/stats/telemetry`, {
      headers: { Authorization: "Bearer anything" },
    });
    expect(statsUnconfigured.status).toBe(404);

    const badReg = await fetch(`${running.url}/v1/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ product: "unknown", install_hash: "not-hex" }),
    });
    expect(badReg.status).toBe(400);

    const installId = randomBytes(32).toString("hex");
    const installHash = sha256Hex(installId);
    const reg1 = await fetch(`${running.url}/v1/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ product: "doriterm", install_hash: installHash }),
    });
    expect(reg1.status).toBe(200);
    const { key } = (await reg1.json()) as { key: string };
    expect(key.length).toBeGreaterThan(10);

    // Re-registering the same install_hash is idempotent and returns the same ingest key.
    const reg2 = await fetch(`${running.url}/v1/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ product: "doriterm", install_hash: installHash }),
    });
    expect(reg2.status).toBe(200);
    expect(((await reg2.json()) as { key: string }).key).toBe(key);

    // Missing ingest key -> 401.
    const noKey = await fetch(`${running.url}/v1/logs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(noKey.status).toBe(401);

    // Oversized body (>256KB) -> 413.
    const oversized = new Uint8Array(MAX_OTLP_BODY_BYTES + 16).fill(0x20);
    const tooBig = await fetch(`${running.url}/v1/logs`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-omo-ingest-key": key },
      body: oversized,
    });
    expect(tooBig.status).toBe(413);

    const resource = buildOtlpResource({
      serviceVersion: "0.1.47",
      instanceId: randomBytes(16).toString("hex"),
      installHash,
      ci: false,
      surface: "web",
      osType: "linux",
      hostArch: "amd64",
      sdkLanguage: "webjs",
    });

    // Invalid event rejected with 400.
    const badBatch = encodeOtlpLogsJson({
      resource,
      scope: { name: "doriterm", version: "0.1.47" },
      records: [
        {
          timeMs: Date.now(),
          eventName: "omo.doriterm_unknown_event",
          attributes: {
            "log.record.uid": crypto.randomUUID().toLowerCase(),
            "omo.traffic": "test",
          },
        },
      ],
    });
    const badResp = await fetch(`${running.url}/v1/logs`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-omo-ingest-key": key },
      body: new TextDecoder().decode(badBatch),
    });
    expect(badResp.status).toBe(400);

    // Mixed valid + invalid batch returns 200 with partialSuccess and stores only the valid record.
    const validUid = crypto.randomUUID().toLowerCase();
    const mixedBatch = encodeOtlpLogsJson({
      resource,
      scope: { name: "doriterm", version: "0.1.47" },
      records: [
        {
          timeMs: Date.now(),
          eventName: "omo.doriterm_app_started",
          attributes: {
            "log.record.uid": validUid,
            "omo.traffic": "test",
            "omo.channel": "stable",
            "omo.launch_kind": "cold",
          },
        },
        {
          timeMs: Date.now(),
          eventName: "omo.doriterm_app_started",
          attributes: {
            "log.record.uid": crypto.randomUUID().toLowerCase(),
            "omo.traffic": "test",
            "omo.channel": "not-a-valid-channel",
            "omo.launch_kind": "cold",
          },
        },
      ],
    });
    const mixedResp = await fetch(`${running.url}/v1/logs`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-omo-ingest-key": key },
      body: new TextDecoder().decode(mixedBatch),
    });
    expect(mixedResp.status).toBe(200);
    const mixedBody = (await mixedResp.json()) as { partialSuccess?: { rejectedLogRecords: number } };
    expect(mixedBody.partialSuccess?.rejectedLogRecords).toBe(1);
    expect(running.telemetry.readStats().totalEvents).toBe(1);

    // Forgetting invalidates the ingest key immediately.
    const forgetResp = await fetch(`${running.url}/v1/forget`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ install_id: installId }),
    });
    expect(forgetResp.status).toBe(202);
    expect(running.telemetry.readStats().registrations).toBe(0);
    expect(running.telemetry.readStats().totalEvents).toBe(0);

    const afterForget = await fetch(`${running.url}/v1/logs`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-omo-ingest-key": key },
      body: new TextDecoder().decode(mixedBatch),
    });
    expect(afterForget.status).toBe(401);
  });
});
