// Opening an agent on the phone restyles the terminal it mounts and the screen it pushes, never the whole page at each
// of the terminal's measurements (#3459 S1). A `:has()` under a universal subject (`*:not(:has(...))`) marks every
// ancestor up to <html> as affected by it, so each node the terminal inserts or removes as it measures its cells
// invalidates the whole document: agent-open restyled ~40,000 elements, ~2,000 at a time, one pass per measurement.
import { type CDPSession, devices } from "@playwright/test";
import { startAgent } from "./agents.ts";
import { atRest } from "./at-rest.ts";
import { expect, test } from "./fixtures.ts";
import { endOwnTerminals } from "./own-terminals.ts";

const { defaultBrowserType: _browser, ...phone } = devices["iPhone 14"];
test.use({ ...phone, serviceWorkers: "block" });

endOwnTerminals();

/** Enough rows that the list under the pushed screen outweighs the terminal that opens over it. */
const AGENTS = 40;

/** How many elements each style recalculation while `act` runs restyled. */
async function restyled(cdp: CDPSession, act: () => Promise<unknown>): Promise<readonly number[]> {
  const counts: number[] = [];
  cdp.on("Tracing.dataCollected", ({ value }: { readonly value: readonly Record<string, unknown>[] }) => {
    for (const { name, args } of value) {
      const count = typeof args === "object" && args !== null && "elementCount" in args ? args.elementCount : null;
      if (name === "UpdateLayoutTree" && typeof count === "number") counts.push(count);
    }
  });
  const complete = new Promise((resolve) => cdp.once("Tracing.tracingComplete", resolve));
  await cdp.send("Tracing.start", { categories: "devtools.timeline", transferMode: "ReportEvents" });
  await act();
  await cdp.send("Tracing.end");
  await complete;
  return counts;
}

test("opening an agent restyles what it mounts, not the whole page at each terminal measurement", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "style recalculations are counted from a CDP trace, which only Chromium has");
  for (let at = 0; at < AGENTS; at += 1) startAgent("host", `restyle-${String(at).padStart(2, "0")}`, "working");
  await page.goto("/");
  const card = page.locator("[data-agent-card]").filter({ hasText: "restyle-00" }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-agent-card]")).toHaveCount(AGENTS, { timeout: 30_000 });
  await atRest(page);
  const listed = await page
    .locator("[data-agent-group-card]")
    .evaluateAll((cards) => cards.reduce((sum, list) => sum + list.querySelectorAll("*").length, 0));
  const cdp = await page.context().newCDPSession(page);
  const counts = await restyled(cdp, async () => {
    await card.click();
    await expect(page.locator("[data-terminal]").first()).toBeVisible({ timeout: 20_000 });
    await atRest(page);
  });
  expect(counts.length, "style recalculations while the agent opened").toBeGreaterThan(0);
  // Each pass restyles what changed: the terminal's subtree and the screen's own elements, not the list kept under it.
  expect(Math.max(...counts), `elements restyled at once, against ${listed} in the Agents list`).toBeLessThan(listed);
});
