import type { Locator, Page } from "@playwright/test";
import { expect, openNewTerminal, test } from "./fixtures.ts";
import { openPhoneTerminal, PHONE } from "./phone-key-bar.ts";

/**
 * App chrome never selects (#3962): a drag across tabs, buttons, headers and the sidebar leaves no selection and paints
 * no highlight, as in a native app, while the terminal and code keep theirs. base.css turns selection off at the root and
 * back on for fields, `pre`, `code` and anything marked `data-selectable`.
 */

const selected = (page: Page): Promise<string> => page.evaluate(() => document.getSelection()?.toString() ?? "");

const userSelect = (target: Locator): Promise<string> =>
  target.evaluate((element) => getComputedStyle(element).userSelect || getComputedStyle(element).webkitUserSelect);

/** Drags the mouse from the top-left corner of `from` to the bottom-right corner of `to`. */
async function dragAcross(page: Page, from: Locator, to: Locator): Promise<void> {
  const start = await from.boundingBox();
  const end = await to.boundingBox();
  if (start === null || end === null) throw new Error("a drag end is not on screen");
  await page.mouse.move(start.x + 2, start.y + 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width - 2, end.y + end.height - 2, { steps: 8 });
  await page.mouse.up();
}

test.describe("selection is opt-in", () => {
  test("a drag across the desktop chrome selects nothing; the terminal stays selectable", async ({ page }) => {
    await page.goto("/");
    const terminal = await openNewTerminal(page);
    const newTab = page.getByRole("button", { name: "New tab" }).first();
    await expect(newTab).toBeVisible();

    await page.evaluate(() => document.getSelection()?.removeAllRanges());
    await dragAcross(page, page.locator("body"), newTab);
    expect(await selected(page)).toBe("");

    expect(await userSelect(page.locator("html"))).toBe("none");
    expect(await userSelect(newTab)).toBe("none");
    expect(await userSelect(terminal)).toBe("text");
  });

  test.describe("on a phone", () => {
    // A touch phone, as every phone spec runs: openPhoneTerminal presses Show keyboard, which a mouse-only window never
    // shows, since there the phone shell opens its keys bar itself (useMouseOnly, #287).
    test.use({ ...PHONE });

    test("a drag across the phone's chrome selects nothing; the terminal stays selectable", async ({ page }) => {
      const terminal = await openPhoneTerminal(page);
      await page.evaluate(() => document.getSelection()?.removeAllRanges());
      const header = page.locator("[data-phone-top]").first();
      await expect(header).toBeVisible();
      await dragAcross(page, header, header);
      expect(await selected(page)).toBe("");

      // Only the root and the opt-ins are read as computed: Firefox and WebKit report `auto` on an element that inherits
      // the root's `none`, though it selects nothing, so the drag above is what checks the header.
      expect(await userSelect(page.locator("html"))).toBe("none");
      expect(await userSelect(terminal)).toBe("text");
      expect(
        await page
          .locator("html")
          .evaluate((element) => getComputedStyle(element).getPropertyValue("-webkit-tap-highlight-color")),
      ).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    });
  });
});
