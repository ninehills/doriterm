import { describe, expect, test } from "bun:test";
import { grepFor, listed, MATRICES, type Matrix, runArgs, unresolved } from "./matrix.ts";

/** `playwright test --list` as it prints the harness today (trimmed to the scenarios these tests name). */
const LIST = `Listing tests:
  [chromium-phone] › lists.perf.ts:25:3 › settings-Keybindings-scroll
  [chromium-phone] › navigation.perf.ts:35:1 › agent-open
  [chromium-phone] › navigation.perf.ts:49:1 › edge-swipe-back
  [chromium-phone] › navigation.perf.ts:57:1 › space-tab-open
  [chromium-phone] › typing.perf.ts:19:1 › type-latin
  [chromium-phone] › typing.perf.ts:52:1 › type-latin-rtt150
  [webkit-phone] › navigation.perf.ts:35:1 › agent-open
  [webkit-phone] › typing.perf.ts:19:1 › type-latin
  [webkit-phone] › typing.perf.ts:52:1 › type-latin-rtt150
Total: 9 tests in 3 files`;

/** The title path Playwright matches --grep against: project, file and title joined by spaces. */
const titlePaths = (text: string): { project: string; scenario: string; path: string }[] =>
  [...listed(text)].flatMap(([project, scenarios]) =>
    [...scenarios].map((scenario) => ({ project, scenario, path: `${project} file.perf.ts ${scenario}` })),
  );

describe("listed", () => {
  test("reads each project's scenario titles from playwright --list", () => {
    const projects = listed(LIST);
    expect([...projects.keys()]).toEqual(["chromium-phone", "webkit-phone"]);
    expect([...(projects.get("webkit-phone") ?? [])]).toEqual(["agent-open", "type-latin", "type-latin-rtt150"]);
  });
});

describe("grepFor", () => {
  test("selects exactly the named scenarios, never one whose title only starts with a name", () => {
    const grep = new RegExp(grepFor(["type-latin", "agent-open"]));
    const picked = titlePaths(LIST)
      .filter((entry) => grep.test(entry.path))
      .map((entry) => `${entry.project} ${entry.scenario}`);
    expect(picked).toEqual([
      "chromium-phone agent-open",
      "chromium-phone type-latin",
      "webkit-phone agent-open",
      "webkit-phone type-latin",
    ]);
  });

  test("a name's regex characters are taken literally", () => {
    expect(new RegExp(grepFor(["a.b"])).test("chromium-phone x.perf.ts a.b")).toBe(true);
    expect(new RegExp(grepFor(["a.b"])).test("chromium-phone x.perf.ts axb")).toBe(false);
  });
});

describe("unresolved", () => {
  const smoke: Matrix = { projects: ["chromium-phone"], scenarios: ["agent-open", "type-latin"], rounds: 5 };

  test("a matrix whose scenarios all exist in its projects resolves", () => {
    expect(unresolved(smoke, listed(LIST))).toEqual([]);
  });

  test("a renamed or removed scenario is named per project, so the run never silently shrinks", () => {
    const renamed: Matrix = { ...smoke, projects: ["chromium-phone", "webkit-phone"], scenarios: ["agent-opened"] };
    expect(unresolved(renamed, listed(LIST))).toEqual(["chromium-phone agent-opened", "webkit-phone agent-opened"]);
  });

  test("a project the config does not define is named", () => {
    expect(unresolved({ ...smoke, projects: ["firefox-phone"] }, listed(LIST))).toEqual([
      "firefox-phone (no such project)",
    ]);
  });

  test("an all-scenarios matrix needs each project to list at least one", () => {
    expect(unresolved({ projects: ["webkit-phone"], scenarios: "all", rounds: 5 }, listed(LIST))).toEqual([]);
    expect(unresolved({ projects: ["firefox-phone"], scenarios: "all", rounds: 5 }, listed(LIST))).toEqual([
      "firefox-phone (no such project)",
    ]);
  });
});

describe("runArgs", () => {
  test("the PR smoke runs its scenarios on Chromium phone only, with the rounds the gates were calibrated on", () => {
    expect(runArgs(MATRICES.smoke)).toEqual([
      "--rounds",
      "5",
      "--project",
      "chromium-phone",
      "--grep",
      grepFor(MATRICES.smoke.scenarios),
    ]);
  });

  test("the nightly matrix runs every scenario on both phone engines, with no --grep", () => {
    expect(runArgs(MATRICES.nightly)).toEqual([
      "--rounds",
      "5",
      "--project",
      "chromium-phone",
      "--project",
      "webkit-phone",
    ]);
  });
});
