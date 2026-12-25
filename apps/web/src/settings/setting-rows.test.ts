import { describe, expect, test } from "bun:test";
import { AGENT_SKILL_ROW, matchSettings } from "./setting-rows.ts";
import { matchSections } from "./settings-search.ts";
import { SECTIONS } from "./settings-sections.tsx";

const titles = (query: string) => matchSettings(query).map((hit) => `${hit.section}: ${hit.title}`);

describe("searching for one setting (#1528)", () => {
  test("a query lists the matching settings themselves, each with its section and explicit anchor", () => {
    expect(titles("cursor")).toContain("terminal: cursor-style");
    expect(titles("text size")).toContain("appearance: Text size");
    expect(titles("awake")).toEqual(["general: Keep the screen awake"]);
    expect(matchSettings("awake")[0]?.anchor).toBe("keep-awake");
    expect(titles("predict")).toEqual(["terminal: Show typing before the host echoes it"]);
    expect(matchSettings("predict")[0]?.anchor).toBe("setting-predict-typing");
    expect(titles("language")).toContain("general: Language");
    expect(titles("mcp")).toContain("mcp: Remote Cluster MCP");
    expect(titles("mcp")).toContain("mcp: Local Host MCP");
  });

  test("bilingual Chinese keywords find settings across sections with stable anchors", () => {
    expect(titles("语言")).toContain("general: Language");
    expect(titles("主题")).toContain("appearance: Appearance");
    expect(titles("更新")).toContain("general: Update channel");
    expect(titles("中继")).toContain("device: Relay");
    expect(titles("预测")).toContain("terminal: Show typing before the host echoes it");
    for (const hit of matchSettings("a")) {
      expect(hit.anchor).not.toBe("");
    }
  });

  test("Draw omo natively, auto-install, core update, window opacity and line loading limit are searchable with stable anchors", () => {
    for (const query of ["omo", "native", "surface"]) {
      expect(titles(query), query).toContain("general: Draw omo natively");
    }
    expect(matchSettings("omo")[0]?.anchor).toBe("setting-native-surfaces");
    expect(titles("自动安装")).toContain("general: Install updates automatically");
    expect(matchSettings("自动安装")[0]?.anchor).toBe("setting-auto-install");
    expect(titles("herdr-core")).toContain("general: herdr-core");
    expect(matchSettings("herdr-core")[0]?.anchor).toBe("setting-core-update");
    expect(titles("opacity")).toContain("appearance: Window opacity");
    expect(titles("lineloading-limit")).toContain("terminal: Line loading limit");
    expect(matchSettings("lineloading-limit")[0]?.anchor).toBe("terminal-lineloading-limit");
  });

  test("a Ghostty key is found by its description as well as its name, and lands on its own row", () => {
    const hit = matchSettings("cursor").find((each) => each.title === "cursor-style");
    expect(hit?.anchor).toBe("terminal-cursor-style");
    expect(hit?.detail).not.toBe("");
  });

  test("Copy on selection is found by its label and its Ghostty config key", () => {
    const hit = matchSettings("copy on selection").find((each) => each.title === "Copy on selection");
    expect(hit?.anchor).toBe("terminal-copy-on-select");
    expect(titles("copy-on-select")).toContain("terminal: Copy on selection");
  });

  test("a row's own words find it: keybinds finds the keybinding import (#1472)", () => {
    expect(titles("keybinds")).toContain("keybindings: Import keybinds…");
    expect(titles("theme")).toContain("appearance: Appearance");
  });

  test("Show app name is found by its title and by Doriterm, wordmark and logo (#2967)", () => {
    for (const query of ["Show app name", "Doriterm", "wordmark", "logo"]) {
      expect(titles(query), query).toContain("appearance: Show app name");
      expect(
        matchSections(SECTIONS, query).map((section) => section.id),
        query,
      ).toContain("appearance");
    }
  });

  test("the agent skill is found by skill and by the agents it serves, and lands on this machine's row in Machines", () => {
    for (const query of ["skill", "agent skill", "Claude", "codex", "opencode"]) {
      const hits = matchSettings(query).filter((hit) => hit.title === "Agent skill");
      expect(
        hits.map((hit) => [hit.section, hit.anchor]),
        query,
      ).toEqual([["machines", AGENT_SKILL_ROW]]);
      expect(
        matchSections(SECTIONS, query).map((section) => section.id),
        query,
      ).toContain("machines");
    }
  });

  test("direct finds no setting: the direct path is off and nothing offers it (#2070)", () => {
    expect(matchSettings("direct")).toEqual([]);
    expect(matchSections(SECTIONS, "direct")).toEqual([]);
  });

  test("an empty query or one nothing holds lists no setting", () => {
    expect(matchSettings("")).toEqual([]);
    expect(matchSettings("   ")).toEqual([]);
    expect(matchSettings("zzz")).toEqual([]);
  });

  test("a section holding a matching setting is listed too, from the same words (#1472)", () => {
    expect(matchSections(SECTIONS, "keybinds").map((section) => section.id)).toEqual(["keybindings"]);
    expect(matchSections(SECTIONS, "cursor-style").map((section) => section.id)).toEqual(["terminal"]);
  });

  test("privacy and diagnostics settings are searchable by telemetry, crash, and forget keywords (#3471)", () => {
    expect(titles("usage analytics")).toContain("privacy: Usage analytics");
    expect(titles("crash reports")).toContain("privacy: Crash reports");
    expect(titles("forget")).toContain("privacy: Delete my telemetry data");
    expect(matchSections(SECTIONS, "telemetry").map((section) => section.id)).toEqual(["privacy"]);
  });
});
