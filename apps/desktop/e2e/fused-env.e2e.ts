// The packaged app's fuses must leave the environment a person starts it with to their terminals: the local host and
// every shell under it inherit the app's environment (main.ts -> host-command.ts -> local-host.ts). A NODE_EXTRA_CA_CERTS
// set at session level must reach them unchanged; the guard wrapper records it exactly as the host received it.
import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import type { DorifaceBridge } from "../src/shared/bridge.ts";
import { scratchHcSession } from "./hc-session.ts";
import { launchOptions, packagedExecutable } from "./launch.ts";

declare global {
  interface Window {
    readonly doriface?: DorifaceBridge;
  }
}

test.skip(packagedExecutable === undefined, "the fuses are written into the packaged app only");

const CA_CERTS = "/nonexistent/dt-ca.pem";

let hc: ReturnType<typeof scratchHcSession> | undefined;
let app: ElectronApplication | undefined;

test.afterAll(async () => {
  try {
    await app?.close();
  } finally {
    await hc?.dispose();
  }
});

test("the local host receives the person's NODE_EXTRA_CA_CERTS unchanged", async () => {
  hc = scratchHcSession();
  const env = Object.fromEntries(
    Object.entries({ ...process.env, ...hc.env, NODE_EXTRA_CA_CERTS: CA_CERTS }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  const launch = await launchOptions([], { env });
  const records = launch.env["DORIFACE_E2E_HOST_RECORDS"];
  if (records === undefined) throw new Error("the guard env did not name the wrapper record file");
  const since = Date.now();
  app = await electron.launch(launch);
  const page = await app.firstWindow();
  await page.waitForSelector("#root > *");
  const started = await page.evaluate(async () => {
    const answer = await window.doriface?.startLocalHost();
    return answer !== undefined && !("failure" in answer);
  });
  expect(started).toBe(true);
  const spawned = (existsSync(records) ? readFileSync(records, "utf8") : "")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { readonly at: number; readonly caCerts?: string | null })
    .filter((record) => record.at >= since);
  expect(spawned.length).toBeGreaterThan(0);
  expect(spawned.at(-1)?.caCerts).toBe(CA_CERTS);
});
