import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DorifaceBridge } from "../src/shared/bridge.ts";
import { LAUNCH_TRACE_ENV, type LaunchTrace } from "../src/shared/launch-trace.ts";
import { type DrivenApp, launchApp } from "./app-driver.ts";
import { fileAppears } from "./file-appears.ts";
import { scratchHcSession } from "./hc-session.ts";

declare global {
  interface Window {
    readonly doriface?: DorifaceBridge;
  }
}

/** Playwright wants a string-only environment. */
const launchEnv = (session: ReturnType<typeof scratchHcSession>, trace: string): Record<string, string> =>
  Object.fromEntries(
    Object.entries({ ...process.env, ...session.env, [LAUNCH_TRACE_ENV]: trace }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
let hc: ReturnType<typeof scratchHcSession> | undefined;
let launched: DrivenApp | undefined;
let traceDir: string | undefined;

test.beforeAll(async () => {
  // Made here, not at import, so --list and other specs' runs leave no scratch session behind.
  const session = scratchHcSession();
  hc = session;
  traceDir = mkdtempSync(join(tmpdir(), "dd-launch-trace-"));
  launched = await launchApp([], { env: launchEnv(session, join(traceDir, "trace.json")) });
});

test.afterAll(async () => {
  try {
    await launched?.close();
  } finally {
    await hc?.dispose();
    if (traceDir !== undefined) rmSync(traceDir, { recursive: true, force: true });
  }
});

const running = (): DrivenApp => {
  if (launched === undefined) throw new Error("the app did not launch");
  return launched;
};

test("the window opens locked down and reaches a local host", async () => {
  const app = running();
  const page: Page = await app.firstWindow();
  // Reload with the listener attached so violations from the very first paint are seen too.
  const violations: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) violations.push(message.text());
  });
  await page.reload();
  await page.waitForSelector("#root > *");
  expect(page.url()).toMatch(/^app:\/\/doriface\//);

  // The app's launch trace records the window's web preferences once its page loaded, so no driver needs the main process.
  if (traceDir === undefined) throw new Error("the launch trace has no folder");
  const traceFile = join(traceDir, "trace.json");
  await fileAppears(traceFile, 30_000);
  const prefs = (JSON.parse(readFileSync(traceFile, "utf8")) as LaunchTrace).webPreferences;
  console.log(`webPreferences ${JSON.stringify(prefs, null, 2)}`);
  expect(prefs).toMatchObject({
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webSecurity: true,
    webviewTag: false,
  });

  const posture = await page.evaluate(async () => ({
    csp: (await fetch(location.href)).headers.get("content-security-policy"),
    node: "process" in globalThis || "require" in globalThis,
    popup: window.open("https://example.com/") === null,
    platform: window.doriface?.platform,
  }));
  console.log(`renderer posture ${JSON.stringify(posture, null, 2)}`);
  expect(posture.csp).toContain("script-src 'self' 'wasm-unsafe-eval';");
  expect(posture).toMatchObject({ node: false, popup: true, platform: process.platform });

  const local = await page.evaluate(async () => {
    const bridge = window.doriface;
    if (bridge === undefined) throw new Error("no window.doriface");
    const answer = await bridge.startLocalHost();
    if ("failure" in answer) throw new Error(answer.failure.details);
    const endpoint = answer;
    const protocol = await new Promise<string>((resolve, reject) => {
      const socket = new WebSocket(endpoint.url, ["doriface.v1", `doriface.token.${endpoint.token}`]);
      socket.addEventListener("open", () => {
        resolve(socket.protocol);
        socket.close();
      });
      socket.addEventListener("error", () => reject(new Error(`could not open ${endpoint.url}`)));
    });
    return { url: endpoint.url, protocol };
  });
  console.log(`local host ${JSON.stringify(local)}`);
  expect(local.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/v1\/hc$/);
  expect(local.protocol).toBe("doriface.v1");

  expect(violations).toEqual([]);

  const screenshot = test.info().outputPath("launch.png");
  await page.screenshot({ path: screenshot });
  console.log(`screenshot ${screenshot}`);
});
