import type { JsonObject } from "@doriface/protocol";
import { panesOf, tabsOf } from "@doriface/protocol/layout";
import { t } from "@doriface/ui";

const HALVES = {
  row: ["left half", "right half"],
  column: ["top half", "bottom half"],
} as const;

/** Where a stopped terminal sat, in words: "was in tab api, left half". Undefined when no tab of the doc shows it. */
export function placeWords(doc: JsonObject, local: string): string | undefined {
  const tabs = tabsOf(doc);
  for (const tab of tabs) {
    const panes = panesOf(tab.root);
    const index = panes.findIndex(({ terminal }) => terminal === local);
    if (index === -1) continue;
    // An unnamed tab is the number the strip shows for it: its place among its space's tabs.
    const number = tabs.filter((each) => each.space === tab.space).indexOf(tab) + 1;
    const name = tab.name === "" ? String(number) : tab.name;
    if (panes.length === 1) return t("was in tab {name}", { name });
    const type = tab.root["type"];
    const halves = panes.length === 2 && (type === "row" || type === "column") ? HALVES[type] : undefined;
    const half = halves?.[index];
    const part = half !== undefined ? t(half) : t("pane {index} of {count}", { index: index + 1, count: panes.length });
    return t("was in tab {name}, {part}", { name, part });
  }
  return undefined;
}
