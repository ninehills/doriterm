import { base64urlEncode, generateX25519, rawStaticKey, secureLink } from "@doriface/crypto";
import { type MeshRelayUsage } from "@doriface/protocol";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";
import { generateToken } from "../auth.ts";
import { relayCommand } from "../commands/relay.ts";
import { type Host, startHost } from "../host.ts";
import { DeviceStore } from "../state/devices.ts";
import { loadHostIdentity } from "../state/host-keys.ts";
import { ByteReader } from "../testing/byte-reader.ts";
import { FakeRelay } from "../testing/fake-relay.ts";
import { createHcSession, HELLO, rpcFrame } from "../testing/hc-session.ts";
import { USAGE_FILE } from "./usage-store.ts";

// Host.stop() never stops the "relay usage" part registered at start (openHostRelayUsage ->
// started("relay usage", () => usage.stop())): the parts ledger is unwound only on a failed start,
// and the hand-written stop chain has no usage.stop(). usage.stop() is the only flusher besides the
// unref'd 5-minute interval (relay-usage.ts), so a clean stop loses every day total counted since
// the last tick — the loss window the contract reserves for a crash ("a stop writes them too",
// relay-usage.ts:8). These tests pin the fixed contract at the observable boundary: after
// host.stop() resolves, the counted day totals are in <stateDir>/relay-usage.json.

const PROOF_BYTES = 64 * 1024;
const SESSION = 41;
const phone = generateX25519();
const phoneKey = base64urlEncode(phone.publicKey);

const logs: string[] = [];
const log = (line: string): void => {
  logs.push(line);
};
const scratch = mkdtempSync(join(tmpdir(), "dh-relay-usage-stop-"));
const session = createHcSession("relay-usage-stop");
const relay = new FakeRelay();
const hosts: Host[] = [];
const stateDirs: string[] = [];

afterAll(async () => {
  await Promise.all(hosts.map((host) => host.stop().catch(() => undefined)));
  await relay.stop();
  await session.dispose();
  for (const dir of stateDirs) rmSync(dir, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

/** A host with a state dir and a relay uplink: the configuration that registers the usage part. */
async function startCountingHost(): Promise<{ host: Host; stateDir: string }> {
  const stateDir = mkdtempSync(join(scratch, "state-"));
  stateDirs.push(stateDir);
  new DeviceStore(stateDir).add(phone.publicKey, "my phone");
  const host = await startHost({
    listen: { hostname: "127.0.0.1", port: 0 },
    token: generateToken(),
    hc: session.hc,
    session: session.name,
    env: session.env,
    stateDir,
    relay: { url: relay.url },
    log,
  });
  hosts.push(host);
  await relay.answers.next();
  return { host, stateDir };
}

/**
 * Real counted relay traffic: a session to the host through the FakeRelay, a hello and a
 * PROOF_BYTES doc.set answered, exactly as relay-usage.test.ts counts its proof bytes. The host's
 * side of the relayed session is what the usage meter taps.
 */
async function countRealTraffic(stateDir: string): Promise<void> {
  const identity = loadHostIdentity(stateDir);
  const link = await secureLink(relay.open(SESSION), {
    role: "initiator",
    hostId: identity.hostId,
    staticKey: rawStaticKey(phone),
    remoteStatic: identity.noise.publicKey,
  });
  const bytes = new ByteReader();
  link.onData((chunk) => bytes.push(chunk));
  link.send(HELLO);
  await bytes.line();
  link.send(rpcFrame(1, "doc.set", { name: "relay-usage-stop-proof", value: "x".repeat(PROOF_BYTES), version: 0 }));
  await bytes.frame();
  link.close();
}

/** The live usage snapshot through the control socket, exactly as the relay usage CLI reads it. */
async function usageNow(stateDir: string): Promise<MeshRelayUsage> {
  let text = "";
  expect(await relayCommand(["usage", "--json", "--state-dir", stateDir], (chunk) => (text += chunk))).toBe(0);
  return JSON.parse(text);
}

/** The persisted total for the proof peer in <stateDir>/relay-usage.json, or undefined when absent. */
function readPersistedTotal(stateDir: string): number | undefined {
  const path = join(stateDir, USAGE_FILE);
  if (!existsSync(path)) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  let total: number | undefined;
  for (const day of (parsed as { days?: { rows?: { peer?: string; received?: number; sent?: number }[] }[] }).days ??
    []) {
    for (const row of day.rows ?? []) {
      if (row.peer === phoneKey) total = (total ?? 0) + (row.received ?? 0) + (row.sent ?? 0);
    }
  }
  return total;
}

describe("the relay usage a clean stop keeps", () => {
  test("after host.stop() the counted day totals are persisted", async () => {
    const { host, stateDir } = await startCountingHost();
    await countRealTraffic(stateDir);

    // The count is in memory before the stop: the live snapshot through the control socket shows it.
    const live = await usageNow(stateDir);
    const counted = live.recent
      .filter((row) => row.peer === phoneKey)
      .reduce((sum, row) => sum + row.received + row.sent, 0);
    expect(counted).toBeGreaterThan(0);

    await host.stop();

    // The contract: a stop writes the day totals too. The file must hold what the live snapshot showed.
    expect(readPersistedTotal(stateDir)).toBe(counted);
  });

  test("a host with no relay keeps no usage and loses nothing (control)", async () => {
    const stateDir = mkdtempSync(join(scratch, "no-relay-"));
    stateDirs.push(stateDir);
    const host = await startHost({
      listen: { hostname: "127.0.0.1", port: 0 },
      token: generateToken(),
      hc: session.hc,
      session: session.name,
      env: session.env,
      stateDir,
      log,
    });
    hosts.push(host);
    await host.stop();
    expect(existsSync(join(stateDir, USAGE_FILE))).toBe(false);
  });
});
