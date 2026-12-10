// A release build reaches only the production relay (#389): Settings > This device offers no relay address to edit and
// no Loopback dev switch, and a custom relay address saved by an older build is never dialled.
import { devices, type Page } from "@playwright/test";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";
import { settingsSection } from "./settings-sections.ts";

// Any port: a session's second and third sockets dial the relay's other HTTPS ports (#1418).
const PRODUCTION = /^wss:\/\/dori\.ninehills\.tech(:\d+)?\//;
const PLAINTEXT = /^ws:\/\/127\.0\.0\.1:9999\//;

/** A paired host saved with a plaintext ws:// relay address, which a release build replaces with the default relay. */
async function savePlaintextRelay(page: Page): Promise<void> {
  const link = {
    mode: "relay",
    relayUrl: "ws://127.0.0.1:9999",
    directUrl: "",
    hostId: "a".repeat(26),
    hostKey: "A".repeat(43),
    loopbackUrl: "",
    token: "",
  };
  await page.addInitScript((value) => localStorage.setItem("doriface.connection", value), JSON.stringify(link));
}

test("Settings > This device offers no relay address to edit and no Loopback dev switch", async ({ page }) => {
  await savePlaintextRelay(page);
  // Nothing in this spec leaves the browser: the production relay is answered here and closes at once.
  await page.routeWebSocket(PRODUCTION, (ws) => ws.close());
  await page.goto("/settings");
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "This device" }).click();
  await expect(page.getByText("dori.ninehills.tech", { exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: /relay/i })).toHaveCount(0);
  await expect(page.getByText("Loopback dev")).toHaveCount(0);
  await expect(page.getByText("127.0.0.1:9999")).toHaveCount(0);
});

test("a link to this computer offers its gateway but no Connect through switch either", async ({ page }) => {
  await page.goto("/settings");
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "This device" }).click();
  await expect(page.getByRole("textbox", { name: "Gateway", exact: true })).toBeVisible();
  await expect(page.getByLabel("Connect through")).toHaveCount(0);
  await expect(page.getByText("Loopback dev")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: /relay/i })).toHaveCount(0);
});

test("with a plaintext relay address saved, the app dials the default relay and never the plaintext one", async ({
  page,
}) => {
  await savePlaintextRelay(page);
  const dialled: string[] = [];
  const production = new Promise<string>((resolve) => {
    void page.routeWebSocket(PRODUCTION, (ws) => {
      dialled.push(ws.url());
      resolve(ws.url());
      ws.close();
    });
  });
  await page.routeWebSocket(PLAINTEXT, (ws) => {
    dialled.push(ws.url());
    ws.close();
  });
  await page.goto("/");
  expect(await production).toMatch(new RegExp(`/v1/client/${"a".repeat(26)}`));
  expect(dialled.filter((url) => PLAINTEXT.test(url))).toEqual([]);
});

// The locked section in both themes at 1440 and 390: CAPTURE=1 CAPTURE_DIR=<dir> bunx playwright test connection-relay-locked
test.describe("capture", () => {
  test.skip(process.env["CAPTURE"] !== "1", "captures run only with CAPTURE=1");
  const { defaultBrowserType: _browser, ...phone } = devices["iPhone 14"];
  for (const width of ["1440", "390"] as const) {
    for (const scheme of ["light", "dark"] as const) {
      test(`Connections at ${width} in ${scheme}`, async ({ browser }, info) => {
        const size = width === "1440" ? { viewport: { width: 1440, height: 900 } } : phone;
        const context = await browser.newContext({ ...size, colorScheme: scheme });
        const page = await context.newPage();
        await savePlaintextRelay(page);
        await page.routeWebSocket(PRODUCTION, (ws) => ws.close());
        await page.goto("/settings");
        await (
          width === "1440"
            ? page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "This device" })
            : settingsSection(page, "This device")
        ).click();
        await expect(page.getByText("dori.ninehills.tech", { exact: true })).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        const out = process.env["CAPTURE_DIR"] ?? info.outputPath();
        await page.screenshot({ path: join(out, `connections-${width}-${scheme}.png`), animations: "disabled" });
        await context.close();
      });
    }
  }
});
