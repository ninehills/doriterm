// #381: a new terminal on an added machine is listed, and shown alone in no document's tab, before its run answers;
// the tab the answer writes must take over the same view, or the keys typed into it while it swaps are lost.
import type { Page } from "@playwright/test";
import { LAYOUT_DOC } from "@doriface/protocol/layout";
import { getCoreDoc, setCoreDoc } from "./core-doc.ts";
import { expect, test } from "./fixtures.ts";
import { routeHcSocket } from "./hc-socket.ts";
import { MACHINE_NAME } from "./machine.ts";
import { hcOn, machineRow, newOn, reconnect } from "./machine-switch.ts";
import { machineConnected } from "./sidebar-seed.ts";

test.use({ serviceWorkers: "block" });

/** The answer to terminal.run: the started terminal, address first. */
const RUN_ANSWER = '"result":{"address"';

/**
 * Starts a terminal on the added machine, types into its view before the run answers and after, and checks the view
 * is the one typed into first. With `layoutAfterClick`, the machine's layout is read only after New space was pressed
 * (and before the run answers), as on a loaded host: the tab is still written by the answer, so the view is kept.
 */
async function typeThroughTheAnswer(page: Page, layoutAfterClick: boolean): Promise<void> {
  // A spec before this one in the worker may have left the machine switched off or asking for a login.
  reconnect();
  await machineConnected(MACHINE_NAME);
  // Only a screen whose layouts hold no tab shows a listed terminal alone, as on a first start.
  const kept = { here: getCoreDoc(LAYOUT_DOC), there: getCoreDoc(LAYOUT_DOC, MACHINE_NAME) };
  setCoreDoc(LAYOUT_DOC, null);
  setCoreDoc(LAYOUT_DOC, null, MACHINE_NAME);
  const link = await routeHcSocket(page);
  // The answer to the page's read of the added machine's layout, by its request's id.
  const layoutRead = (): string | undefined =>
    link
      .sent()
      .map(
        (frame) =>
          new RegExp(`"id":(\\d+),"method":"doc\\.get","params":\\{"name":"${LAYOUT_DOC}","on":"${MACHINE_NAME}"`).exec(
            frame,
          )?.[1],
      )
      .find((id) => id !== undefined);
  const layoutAnswer = (frame: string): boolean => {
    const id = layoutRead();
    return id !== undefined && frame.includes(`{"id":${id},"jsonrpc"`);
  };
  const releaseLayout = layoutAfterClick ? link.holdFromHost(layoutAnswer) : () => undefined;
  let address = "";
  try {
    await page.goto("/");
    await expect(machineRow(page)).toContainText("connected", { timeout: 20_000 });
    const releaseAnswer = link.holdFromHost(RUN_ANSWER);
    await newOn(page).click({ force: true });
    const alone = page.locator('[data-tab-id="transient"]');
    const terminal = page.locator(`[data-terminal^="${MACHINE_NAME}/"]`);
    await expect(terminal).toContainText("$", { timeout: 15_000 });
    await expect(alone).toHaveCount(1);
    address = (await terminal.getAttribute("data-terminal")) ?? "";
    await terminal.evaluate((view) => view.setAttribute("data-before-answer", ""));
    await terminal.click();
    await page.keyboard.type("echo kept-");

    // The answer writes the tab into a layout the page has read.
    releaseLayout();
    await expect.poll(() => link.received().some(layoutAnswer), { timeout: 15_000 }).toBe(true);
    releaseAnswer();
    await expect(alone).toHaveCount(0, { timeout: 15_000 });
    await page.keyboard.type("whole");
    await page.keyboard.press("Enter");

    await expect(terminal).toContainText("kept-whole", { timeout: 15_000 });
    await expect(page.locator(`[data-terminal="${address}"][data-before-answer]`)).toHaveCount(1);
  } finally {
    releaseLayout();
    const local = address.slice(MACHINE_NAME.length + 1);
    if (local !== "") {
      hcOn("machine", ["kill", local]);
      hcOn("machine", ["rm", local]);
    }
    setCoreDoc(LAYOUT_DOC, kept.here);
    setCoreDoc(LAYOUT_DOC, kept.there, MACHINE_NAME);
  }
}

test("typing into a new terminal on an added machine while its tab is being written loses no key", async ({ page }) => {
  await typeThroughTheAnswer(page, false);
});

test("a machine whose layout is read after New space was pressed still writes the tab into the view typed into", async ({
  page,
}) => {
  await typeThroughTheAnswer(page, true);
});
