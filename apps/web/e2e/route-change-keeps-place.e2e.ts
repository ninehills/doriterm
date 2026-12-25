// #2531, #2532, #2537 together: what a person arranged and had open is the same after the page's route moves to the
// other host and back. The machine order (#2531), the terminal a phone had open (#2532), and the tab a device had open
// plus a space's colour (#2537) all used to be kept relative to the host the page goes through, so each was lost when
// that host changed. The second route is the e2e host's added machine with a gateway of its own (second-route.ts); a
// route change is a page loaded again with the other gateway saved, as a phone does after the browser discarded it.
import type { BrowserContext, Page } from "@playwright/test";
import { startAgent } from "./agents.ts";
import { coreDocOn, setCoreDoc } from "./core-doc.ts";
import { expect, test } from "./fixtures.ts";
import { seedSpaces } from "./layout-doc.ts";
import { MACHINE_NAME } from "./machine.ts";
import { FIRST, FIRST_URL, routeThrough, SECOND_OWN, type SecondRoute, startSecondRoute } from "./second-route.ts";

test.use({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });

const ORDER_DOC = "doriface";
const PHONE = { width: 390, height: 844 };

/** The machine order a core holds, as its `doriface` document names it. */
const storedOrder = (core: "host" | "machine"): unknown =>
  Reflect.get(Reflect.get(Object(coreDocOn(ORDER_DOC, core)), "value") ?? {}, "machine_order");

let second: SecondRoute | undefined;

const clearOrders = (): void => {
  setCoreDoc(ORDER_DOC, null);
  setCoreDoc(ORDER_DOC, null, undefined, "machine");
};

test.beforeAll(async () => {
  second = await startSecondRoute();
});

test.afterAll(async () => {
  seedSpaces([]);
  clearOrders();
  await second?.stop();
});

const machineOf = (name: string | null | undefined): string =>
  name === FIRST ? "first" : name === MACHINE_NAME || name === SECOND_OWN ? "second" : `unknown:${String(name)}`;
const order = async (page: Page): Promise<readonly string[]> =>
  (
    await page
      .locator("[data-machine-row]")
      .evaluateAll((els) => els.map((el) => el.querySelector("span[title]")?.getAttribute("title")))
  ).map(machineOf);
const spaceRow = (page: Page, name: string) =>
  page.getByRole("complementary", { name: "Workspace" }).getByRole("button", { name: new RegExp(`^${name}\\b`) });
const colourOf = async (page: Page, name: string): Promise<string | undefined> =>
  (await spaceRow(page, name).locator("span[aria-hidden]").first().getAttribute("class"))
    ?.split(/\s+/)
    .find((token) => token.startsWith("bg-avatar-"));
const selectedTab = (page: Page) => page.getByRole("tablist", { name: "Tabs" }).getByRole("tab", { selected: true });
const terminal = (page: Page) => page.locator("[data-terminal]").first();
/** A terminal's own id: its address is bare on its own core and `<machine>/<id>` through the other one. */
const terminalId = async (page: Page): Promise<string | undefined> =>
  (await terminal(page).getAttribute("data-terminal"))?.split("/").at(-1);

/**
 * Loads the desktop page and the phone page again through `url` (the phone at `address`, the page it had open) and
 * checks, without stopping at the first loss, that each still shows what was arranged and opened before.
 */
async function expectKeptThrough(context: BrowserContext, url: string, kept: Kept): Promise<void> {
  const desk = await routeThrough(await context.newPage(), url);
  await expect.soft(selectedTab(desk), "#2537: the tab the device had open").toHaveText(/two/, { timeout: 20_000 });
  await expect.soft.poll(async () => order(desk), { message: "#2531: the machine order" }).toEqual(kept.order);
  expect.soft(await colourOf(desk, "rctwo"), "#2537: the space's colour").toBe(kept.colour);
  const phone = await context.newPage();
  await phone.setViewportSize(PHONE);
  await routeThrough(phone, url, kept.address);
  await expect.soft(terminal(phone), "#2532: the phone's open terminal").toBeVisible({ timeout: 30_000 });
  if ((await terminal(phone).count()) > 0) expect.soft(await terminalId(phone)).toBe(kept.terminal);
}

interface Kept {
  readonly order: readonly string[];
  readonly colour: string | undefined;
  readonly address: string;
  readonly terminal: string | undefined;
}

test("the machine order, a phone's open terminal, the open tab and a space's colour survive a route change and the way back", async ({
  context,
}) => {
  test.setTimeout(180_000);
  clearOrders();
  const one = startAgent("host", "rc-one", "idle", "rcone");
  const two = startAgent("host", "rc-two", "idle", "rctwo");
  // The fixture's terminal guard ends the two agents once the test is over.
  seedSpaces([
    { id: "spc-rcone", name: "rcone", folder: "", tabs: [{ id: "tb-rcone", name: "one", terminal: one }] },
    { id: "spc-rctwo", name: "rctwo", folder: "", tabs: [{ id: "tb-rctwo", name: "two", terminal: two }] },
  ]);

  // Arranged and opened through the first host: the machines moved, the space rctwo with its tab open.
  const desk = await routeThrough(await context.newPage(), FIRST_URL);
  const before = await order(desk);
  await desk.locator("[data-machine-row]").first().click({ button: "right" });
  await desk.getByRole("menuitem", { name: "Move down" }).click();
  const arranged = before.toReversed();
  await expect.poll(async () => order(desk)).toEqual(arranged);
  await spaceRow(desk, "rctwo").click();
  await expect(selectedTab(desk)).toHaveText(/two/, { timeout: 20_000 });
  const colour = await colourOf(desk, "rctwo");
  expect(colour).toBeDefined();

  // The phone opens rctwo's terminal through the first host.
  const phone = await context.newPage();
  await phone.setViewportSize(PHONE);
  await routeThrough(phone, FIRST_URL, "/?v=spaces");
  await phone
    .getByRole("button", { name: /^rctwo\b/ })
    .first()
    .click({ timeout: 20_000 });
  await phone.locator("[data-tab-map] > button").first().click({ timeout: 10_000 });
  await expect(terminal(phone)).toBeVisible({ timeout: 20_000 });
  const place = new URL(phone.url());
  const kept = {
    order: arranged,
    colour,
    address: `${place.pathname}${place.search}`,
    terminal: await terminalId(phone),
  };

  // Away: the route moves to the second host. And back to the first.
  await expectKeptThrough(context, second?.url ?? "", kept);
  await expectKeptThrough(context, FIRST_URL, kept);

  // One order, held by both cores: neither route reads an order of its own.
  expect(storedOrder("machine")).toEqual(storedOrder("host"));
});
