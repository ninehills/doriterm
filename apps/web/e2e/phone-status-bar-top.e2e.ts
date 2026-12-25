// #2533: iOS answers a tap on the status bar by scrolling the document's own scroller to the top, and nothing else. The
// phone's screens fill the viewport and scroll inside their own lists, so the tap had nothing to act on. The test does
// what the tap does (the document scrolls to 0 with no touch on the page) and expects the list in view at its top.
// Runs in Chromium by default; E2E_BROWSERS=all --project=webkit runs it in WebKit, the engine iOS uses.
import { devices, type Locator, type Page } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endAgent, startAgent } from "./agents.ts";
import { atRest } from "./at-rest.ts";
import { expect, test } from "./fixtures.ts";
import { seedSpaces } from "./layout-doc.ts";

const { defaultBrowserType: _engine, ...IPHONE } = devices["iPhone 14"];
test.use({ ...IPHONE, viewport: { width: 390, height: 844 }, serviceWorkers: "block" });

const COUNT = 24;
const SPACE = "topspace";

/** COUNT agents, each a tab of one space, so the Agents list and the space's Tabs screen both run past one screen. */
function seed(): string[] {
  const root = mkdtempSync(join(tmpdir(), "phone-status-bar-top-"));
  const addresses = Array.from({ length: COUNT }, (_, at) =>
    startAgent("host", `top${String(at + 1).padStart(2, "0")}`, "idle", SPACE),
  );
  seedSpaces([
    {
      id: "spc-top",
      name: SPACE,
      folder: mkdtempSync(join(root, "space-")),
      tabs: addresses.map((terminal, at) => ({ id: `tb-top-${at}`, name: "", terminal })),
    },
  ]);
  return addresses;
}

const agentsList = (page: Page) => page.locator('[data-slot="tab-panel"]:not([inert]) [data-slot="agents-list"]');

/** Scrolls the list to its end and waits for it to hold there. */
async function scrollToEnd(list: Locator): Promise<number> {
  const room = await list.evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(room, "the list overflows the screen").toBeGreaterThan(300);
  await list.evaluate((el, top) => el.scrollTo({ top, behavior: "instant" }), room);
  await expect.poll(() => list.evaluate((el) => Math.round(el.scrollTop))).toBe(room);
  return room;
}

/** The status bar's tap: iOS scrolls the document to its top, with no touch on the page. */
const statusBarTap = (page: Page): Promise<void> =>
  page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));

/** The document is parked one pixel down, so the next tap has a scroll to make. */
const parked = (page: Page): Promise<void> =>
  expect.poll(() => page.evaluate(() => Math.round(window.scrollY)), "parked for the next tap").toBe(1);

async function tapTakesToTop(page: Page, list: Locator, round: number): Promise<void> {
  await scrollToEnd(list);
  await statusBarTap(page);
  await expect.poll(() => list.evaluate((el) => Math.round(el.scrollTop)), `tap ${round}`).toBe(0);
  await parked(page);
}

async function expectTapTakesToTop(page: Page, list: Locator): Promise<void> {
  await parked(page);
  // Twice: the tap is answered again once the document is parked anew.
  await tapTakesToTop(page, list, 1);
  await tapTakesToTop(page, list, 2);
}

test("on an iPhone, the status bar's tap takes the Agents list and a space's tabs to the top (#2533)", async ({
  page,
}) => {
  const addresses = seed();
  try {
    await page.goto("/");
    const list = agentsList(page);
    await expect(list.getByRole("button", { name: /top24/ }).first()).toBeVisible({ timeout: 20_000 });
    await expectTapTakesToTop(page, list);

    await page.goto("/?v=spaces");
    const spaceRow = page.getByRole("button", { name: new RegExp(`^${SPACE}\\b`) }).first();
    await expect(spaceRow).toBeVisible({ timeout: 20_000 });
    await spaceRow.click();
    const tabs = page.locator('[data-slot="space-tabs"]');
    await expect(tabs.getByRole("button", { name: /top24/ }).first()).toBeVisible({ timeout: 20_000 });
    // The tap targets the list at screen center. The rows are visible while the space is still sliding in.
    await atRest(page);
    await expectTapTakesToTop(page, tabs);
  } finally {
    addresses.forEach((address) => endAgent("host", address));
  }
});

test("on an iPhone, the status bar's tap takes Settings, opened over the lists, to its top (#2533)", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Agents", exact: true })).toBeVisible({ timeout: 20_000 });
  await page
    .getByRole("link", { name: /^Settings/ })
    .first()
    .click();
  const sheet = page.getByRole("dialog", { name: "Settings" });
  await expect(sheet.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  // The longest section, so the body runs well past one screen.
  await sheet.getByRole("button", { name: "Keybindings", exact: true }).click();
  await expect(sheet.getByRole("heading", { level: 1, name: "Keybindings" })).toBeVisible();
  await expectTapTakesToTop(page, page.locator('[data-slot="settings-body"]'));
});

test("on an iPhone, the page moved by a finger is not the status bar's tap: the list stays where it is (#2533)", async ({
  page,
}) => {
  const addresses = seed();
  try {
    await page.goto("/");
    const list = agentsList(page);
    await expect(list.getByRole("button", { name: /top24/ }).first()).toBeVisible({ timeout: 20_000 });
    await parked(page);
    const room = await scrollToEnd(list);
    // A drag on the header moves the page its one pixel: a touch is on the page while it scrolls.
    await page.evaluate(() => {
      window.dispatchEvent(new Event("touchstart"));
      window.scrollTo({ top: 0, behavior: "instant" });
    });
    await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBe(0);
    await page.evaluate(() => window.dispatchEvent(new Event("touchend")));
    await parked(page);
    expect(await list.evaluate((el) => Math.round(el.scrollTop)), "the list did not move").toBe(room);
  } finally {
    addresses.forEach((address) => endAgent("host", address));
  }
});
