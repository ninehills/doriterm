import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TabBar, type WorkspaceTab } from "./tab-bar.tsx";

/** The pinned group's opening tag and the ids of the tabs in it and in the scroller of the other tabs. */
function groups(tabs: readonly WorkspaceTab[]): { pinsTag: string; pinned: string[]; rest: string[] } {
  const html = renderToStaticMarkup(<TabBar tabs={tabs} activeId={tabs[0]?.id ?? ""} />);
  const pinsAt = html.indexOf("data-tab-pins");
  const restAt = html.indexOf("data-tab-scroll");
  const ids = (from: number, to: number) =>
    [...html.slice(from, to).matchAll(/data-tab-id="([^"]+)"/g)].map((match) => match[1] ?? "");
  return {
    pinsTag: pinsAt === -1 ? "" : html.slice(html.lastIndexOf("<", pinsAt), html.indexOf(">", pinsAt)),
    pinned: pinsAt === -1 ? [] : ids(pinsAt, restAt),
    rest: ids(restAt, html.length),
  };
}

describe("the pinned tabs of the strip (#1916)", () => {
  test("a pinned tab given after an unpinned one still shows in the pinned group, in front", () => {
    const { pinned, rest } = groups([
      { id: "a", title: "a" },
      { id: "b", title: "b", pinned: true },
      { id: "c", title: "c" },
    ]);
    expect([pinned, rest]).toEqual([["b"], ["a", "c"]]);
  });

  test("the pinned group can shrink and scroll, so many pins never squeeze the other tabs out", () => {
    const { pinsTag } = groups([
      { id: "p", title: "p", pinned: true },
      { id: "a", title: "a" },
    ]);
    expect(pinsTag).toContain("min-w-0");
    expect(pinsTag).toContain("overflow-x-auto");
    expect(pinsTag).not.toContain("shrink-0");
  });
});
