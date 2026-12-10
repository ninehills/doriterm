import { describe, expect, test } from "bun:test";
import { matchSections } from "./settings-search.ts";
import { SECTIONS } from "./settings-sections.tsx";

const found = (query: string) => matchSections(SECTIONS, query).map((section) => section.id);

describe("searching across settings (#1460)", () => {
  test.each([
    ["theme", ["appearance", "terminal"]],
    ["font", ["appearance", "terminal"]],
    ["relay", ["device", "machines"]],
    ["shortcut", ["keybindings", "keyboard"]],
    ["push", ["notifications"]],
    ["dictation", ["voice"]],
    ["invite", ["machines"]],
    ["skill", ["machines"]],
    ["approval", ["machines"]],
    ["pair a device", ["device"]],
    ["revoke", ["device", "machines"]],
    ["chords", ["keyboard"]],
    ["mcp", ["mcp"]],
    ["language", ["general", "voice"]],
    ["predict", ["terminal"]],
    ["语言", ["general", "voice"]],
    ["主题", ["appearance"]],
    ["更新", ["general"]],
    ["中继", ["device", "machines"]],
    ["预测", ["terminal"]],
  ] as const)("%s finds the sections that hold it, in list order", (query, ids) => {
    expect(found(query)).toEqual([...ids]);
  });

  test("a section's own name finds it, whatever the case and the spaces around it", () => {
    expect(found("  KEYBOARD ")).toEqual(["keyboard"]);
    expect(found("connect a machine")).toEqual(["machines"]);
    expect(found("  CONNECTION ")).toContain("device");
  });

  test("an empty query lists every section; one nothing holds lists none", () => {
    expect(found("")).toEqual(SECTIONS.map((section) => section.id));
    expect(found("   ")).toEqual(SECTIONS.map((section) => section.id));
    expect(found("zzz")).toEqual([]);
  });
});
