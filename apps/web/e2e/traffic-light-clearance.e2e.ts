import type { Page } from "@playwright/test";
import { atRest } from "./at-rest.ts";
import { expect, openNewTerminal, test } from "./fixtures.ts";
import { routeHcSocket } from "./hc-socket.ts";
import { insertBeforePageSheets, MAC_INSET_CSS } from "./sidebar-hig-probe.ts";

/** The macOS window buttons' frame (apps/desktop TRAFFIC_LIGHTS: x 12, y 14, 54 x 16), with 1 px of air around it. */
const LIGHTS = { left: 11, top: 13, right: 67, bottom: 31 } as const;

/** Every drawn border side, and the sidebar's own edge, that crosses or touches the window buttons. */
function edgesOnLights(page: Page): Promise<string[]> {
  return page.evaluate((lights) => {
    const hits: string[] = [];
    const crosses = (x0: number, y0: number, x1: number, y1: number): boolean =>
      x1 >= lights.left && x0 <= lights.right && y1 >= lights.top && y0 <= lights.bottom;
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || Number.parseFloat(style.opacity) === 0) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const sides = [
        ["top", r.left, r.top, r.right, r.top],
        ["right", r.right, r.top, r.right, r.bottom],
        ["bottom", r.left, r.bottom, r.right, r.bottom],
        ["left", r.left, r.top, r.left, r.bottom],
      ] as const;
      for (const [side, x0, y0, x1, y1] of sides) {
        const width = Number.parseFloat(style.getPropertyValue(`border-${side}-width`));
        if (width > 0 && style.getPropertyValue(`border-${side}-style`) !== "none" && crosses(x0, y0, x1, y1))
          hits.push(`${el.tagName.toLowerCase()}.${el.className} border-${side} @${Math.round(x0)},${Math.round(y0)}`);
      }
    }
    const aside = document.querySelector<HTMLElement>('aside[aria-label="Workspace"]')?.getBoundingClientRect();
    if (aside !== undefined && aside.width > 0 && aside.right <= lights.right)
      hits.push(`sidebar edge @${Math.round(aside.right)}`);
    return hits;
  }, LIGHTS);
}

test.use({ serviceWorkers: "block", deviceScaleFactor: 1 });

for (const [tier, width] of [
  ["medium", 800],
  ["wide", 1280],
] as const) {
  test(`no border or rail edge crosses the macOS window buttons (${tier}, #3925)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 820 });
    await routeHcSocket(page);
    await page.goto("/");
    await insertBeforePageSheets(page, MAC_INSET_CSS);
    await openNewTerminal(page);
    await atRest(page);
    expect(await edgesOnLights(page)).toEqual([]);
  });
}
