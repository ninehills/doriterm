import { describe, expect, test } from "bun:test";
import { CONNECT_GROUP, DEFAULT_SECTION, SECTIONS, groupSections, sectionFromLink } from "./settings-sections.tsx";

describe("settings sections: 4 groups x 12 pages and legacy hash compatibility", () => {
  test("the navigation has 12 sections with General as default and no separate Connect a machine entry", () => {
    expect(DEFAULT_SECTION).toBe("general");
    expect(SECTIONS).toHaveLength(12);
    expect(SECTIONS.map((section) => section.id)).toEqual([
      "general",
      "appearance",
      "terminal",
      "device",
      "machines",
      "mcp",
      "keybindings",
      "keyboard",
      "voice",
      "links",
      "notifications",
      "privacy",
    ]);
    expect(SECTIONS.map((section) => section.label)).not.toContain("Connect a machine");
    expect(SECTIONS.map((section) => section.id as string)).not.toContain("pair");
  });

  test.each(["#pair", "#connect", `#${CONNECT_GROUP}`])(
    "an older or deep link to %s opens Machines on its collapsible From a terminal block",
    (hash) => {
      expect(sectionFromLink(hash)).toEqual({ section: "machines", group: CONNECT_GROUP, named: true });
    },
  );

  test("legacy aliases and section ids resolve cleanly, and anything else opens General", () => {
    expect(sectionFromLink("#general")).toEqual({ section: "general", named: true });
    expect(sectionFromLink("#about")).toEqual({ section: "general", named: true });
    expect(sectionFromLink("#keep-awake")).toEqual({ section: "general", group: "keep-awake", named: true });
    expect(sectionFromLink("#device")).toEqual({ section: "device", named: true });
    expect(sectionFromLink("#machines")).toEqual({ section: "machines", named: true });
    expect(sectionFromLink("#mcp")).toEqual({ section: "mcp", named: true });
    expect(sectionFromLink("#voice")).toEqual({ section: "voice", named: true });
    expect(sectionFromLink("#privacy")).toEqual({ section: "privacy", named: true });
    expect(sectionFromLink("")).toEqual({ section: "general", named: false });
    expect(sectionFromLink("#nope")).toEqual({ section: "general", named: false });
  });

  test("the 4 groups keep the navigation's order, each listed once", () => {
    const groups = groupSections(SECTIONS);
    expect(groups.map((entry) => entry.group)).toEqual(["General", "Network", "Input", "System"]);
    expect(groups.flatMap((entry) => entry.entries)).toEqual([...SECTIONS]);
  });
});
