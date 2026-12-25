import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";
import { generateToken } from "./auth.ts";
import { type Host, startHost } from "./host.ts";
import { DEVICES_FILE } from "./state/devices.ts";

// Host.stop() stopped the second watchRevocations instance ("state watch") but never the first
// ("revocation watch", registered during the E2EE setup), so after stop() resolved a devices.json
// change still ran closeRevoked and prune on the stopped host's closed stores. The tests pin the
// fixed contract at the observable boundary: after stop() resolves, an authorization-file change
// reaches neither callback.

const logs: string[] = [];
const log = (line: string): void => {
  logs.push(line);
};
const scratch = mkdtempSync(join(tmpdir(), "dh-revocation-watch-stop-"));

/** A stub `hc` good enough to start and stop a host that never serves a client: version + ls only. */
function writeStubHc(dir: string): string {
  const path = join(dir, "hc");
  writeFileSync(
    path,
    '#!/bin/sh\ncase "$1" in\n  --version) echo "hc 0.1.99" ;;\n  ls) echo \'{"terminals":[]}\' ;;\n  *) sleep 300 ;;\nesac\n',
  );
  chmodSync(path, 0o755);
  return path;
}

const hc = writeStubHc(scratch);
const hosts: Host[] = [];

async function startOn(stateDir?: string): Promise<Host> {
  const host = await startHost({
    listen: { hostname: "127.0.0.1", port: 0 },
    token: generateToken(),
    hc,
    ...(stateDir === undefined ? {} : { stateDir }),
    log,
  });
  hosts.push(host);
  return host;
}

const withStateDir = (): string => mkdtempSync(join(scratch, "state-"));

/** One authorization-file event into the watched dir (devices.json is in the watched set). */
const writeRevocationEvent = (stateDir: string): void =>
  writeFileSync(join(stateDir, DEVICES_FILE), `{"revoked-at":${Date.now()}}\n`);

/** A closeRevoked run against closed stores is what logs the unreadable-devices line (LiveSessions). */
const unreadableLogs = (): number =>
  logs.filter((line) => line.includes("cannot read the devices or mesh file")).length;

/** The watch reports its own death: the line only appears when the watch ended without being stopped. */
const watchDied = (): boolean => logs.some((line) => line.startsWith("revocation watch stopped,"));

/** Waits for the event `read` reports, at most `timeoutMs`: the deadline is a circuit breaker, never the signal. */
async function until(read: () => boolean, timeoutMs: number): Promise<boolean> {
  if (read()) return true;
  if (timeoutMs <= 0) return false;
  await Bun.sleep(10);
  return until(read, timeoutMs - 10);
}

afterAll(async () => {
  await Promise.all(hosts.map((host) => host.stop().catch(() => undefined)));
  rmSync(scratch, { recursive: true, force: true });
});

describe("the first revocation watch", () => {
  test("a devices.json change after stop() reaches neither callback", async () => {
    const stateDir = withStateDir();
    const host = await startOn(stateDir);
    // The watch is up: a watch that never started would make the absence below vacuous.
    expect(watchDied()).toBe(false);
    await host.stop();

    const unreadableAtStop = unreadableLogs();
    writeRevocationEvent(stateDir);
    // Pre-fix the surviving watcher fired within this window's first polls; the fix leaves the count alone.
    const fired = await until(() => unreadableLogs() > unreadableAtStop, 1_200);
    expect(fired).toBe(false);
  });

  test("a second stop stays inert after the first (idempotent shutdown)", async () => {
    const stateDir = withStateDir();
    const host = await startOn(stateDir);
    await host.stop();

    // Idempotency is unchanged: a second stop resolves and a further change still reaches nothing.
    await expect(host.stop()).resolves.toBeUndefined();
    const unreadableAtStop = unreadableLogs();
    writeRevocationEvent(stateDir);
    const fired = await until(() => unreadableLogs() > unreadableAtStop, 1_200);
    expect(fired).toBe(false);
  });

  test("a live host's watch stays armed across an event (control)", async () => {
    const stateDir = withStateDir();
    const host = await startOn(stateDir);
    writeRevocationEvent(stateDir);
    // A change while running must not tear the watch down; closeRevoked on open stores logs nothing.
    const died = await until(watchDied, 1_200);
    expect(died).toBe(false);
    await host.stop();
    expect(watchDied()).toBe(false);
  });

  test("without a state dir no revocation watch is registered (control)", async () => {
    const host = await startOn();
    await host.stop();
    expect(watchDied()).toBe(false);
  });
});
