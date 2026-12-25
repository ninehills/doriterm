import { _electron as electron, type Browser, type Page } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { attach, quit } from "../scripts/perf/app-session.ts";
import { startApp } from "../scripts/perf/launch-timing.ts";
import { launchOptions } from "./launch.ts";

/** What a spec drives: an ElectronApplication satisfies it, and so does a packaged app attached over CDP. */
export interface DrivenApp {
  firstWindow(): Promise<Page>;
  process(): ChildProcess;
  close(): Promise<void>;
}

/**
 * How the packaged app is driven. `electron` is Playwright's electron.launch, which attaches through the Node inspector.
 * `cdp` attaches over Chromium's DevTools protocol (--remote-debugging-port, a Chromium switch), as the perf harness
 * does, so a build whose Node inspector is off can still be driven.
 */
export type Driver = "electron" | "cdp";
export const driver: Driver = process.env["DORIFACE_E2E_DRIVER"] === "cdp" ? "cdp" : "electron";

type LaunchOptionsInput = NonNullable<Parameters<typeof launchOptions>[1]>;

/**
 * Starts the app with launchOptions' guarded env, seeded profile and args. Under `cdp` the packaged app still starts
 * through attach-after-first-load, which holds the DevTools line until the app: document exists (#13).
 */
export async function launchApp(extra: readonly string[], options: LaunchOptionsInput = {}): Promise<DrivenApp> {
  const launch = await launchOptions(extra, options);
  if (driver === "electron") return electron.launch(launch);
  if (!("executablePath" in launch)) {
    throw new Error("DORIFACE_E2E_DRIVER=cdp drives a packaged app: set DORIFACE_E2E_EXECUTABLE");
  }
  const app = await startApp(launch.executablePath, launch.args, launch.env);
  let attached: { browser: Browser; page: Page };
  try {
    attached = await attach(app);
  } catch (error) {
    await quit(app, undefined, []);
    throw error;
  }
  return {
    firstWindow: () => Promise.resolve(attached.page),
    process: () => app.child,
    close: () => quit(app, attached.browser, []),
  };
}

/**
 * Adds a style sheet to the page as webContents.insertCSS does, through the page's own DevTools session, so it works
 * under either driver. An inspector style sheet, like insertCSS's, is not subject to the page's CSP.
 */
export async function insertAppCss(page: Page, css: string): Promise<void> {
  const session = await page.context().newCDPSession(page);
  await session.send("DOM.enable");
  await session.send("CSS.enable");
  const { frameTree } = await session.send("Page.getFrameTree");
  const { styleSheetId } = await session.send("CSS.createStyleSheet", { frameId: frameTree.frame.id });
  await session.send("CSS.setStyleSheetText", { styleSheetId, text: css });
}
