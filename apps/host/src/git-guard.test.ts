import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseScopedConfig } from "./git-config-scopes.ts";
import { canonical, overridesFor } from "./git-guard.ts";

const noTools = { PATH: "/nonexistent" };

describe("canonical", () => {
  test.each([
    "git-lfs clean -- %f",
    "git-lfs smudge -- %f",
    "git-lfs smudge --skip -- %f",
    "git-lfs filter-process",
    "git-lfs filter-process --skip",
  ])("keeps git-lfs's own form %p", (value) => {
    expect(canonical(value, noTools)).toBe(value);
  });

  test.each(["git-lfs clean -- %f; id", "sh -c git-lfs", "/tmp/x/git-lfs clean -- %f", "cat", ""])(
    "refuses %p",
    (value) => {
      expect(canonical(value, noTools)).toBeUndefined();
    },
  );

  test("git-crypt's form is rewritten to the git-crypt on PATH, or refused when there is none", () => {
    const dir = mkdtempSync(join(tmpdir(), "git-guard-"));
    try {
      writeFileSync(join(dir, "git-crypt"), "#!/bin/sh\n", { mode: 0o755 });
      const onPath = { PATH: dir };
      expect(canonical('"/old/place/git-crypt" clean', onPath)).toBe(`"${join(dir, "git-crypt")}" clean`);
      expect(canonical("git-crypt smudge", onPath)).toBe(`"${join(dir, "git-crypt")}" smudge`);
      expect(canonical('"/old/place/git-crypt" smudge; id', onPath)).toBeUndefined();
      expect(canonical('"/old/place/git-crypt" clean', noTools)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("parseScopedConfig reads scope, key and value, and a valueless key", () => {
  const text =
    "global\0filter.lfs.clean\ngit-lfs clean -- %f\0local\0filter.x.clean\nsh -c 'a\nb'\0local\0filter.y.required\0";
  expect(parseScopedConfig(text)).toEqual([
    { key: "filter.lfs.clean", value: "git-lfs clean -- %f", protected: true },
    { key: "filter.x.clean", value: "sh -c 'a\nb'", protected: false },
    { key: "filter.y.required", value: "", protected: false },
  ]);
});

const entry = (key: string, value: string, isProtected = false) => ({ key, value, protected: isProtected });

describe("overridesFor", () => {
  test("a repository's own command is emptied and its driver made optional; the user's own config is left alone", () => {
    expect(
      overridesFor(
        [entry("filter.lfs.clean", "git-lfs clean -- %f", true), entry("filter.x.clean", "run-me")],
        noTools,
      ),
    ).toEqual([
      ["filter.x.clean", ""],
      ["filter.x.required", "false"],
    ]);
  });

  test("a repository's command for a driver the user configured runs the user's command", () => {
    expect(
      overridesFor(
        [entry("filter.lfs.clean", "git-lfs clean -- %f", true), entry("filter.lfs.clean", "run-me")],
        noTools,
      ),
    ).toEqual([["filter.lfs.clean", "git-lfs clean -- %f"]]);
  });

  test("two repositories that disagree on a canonical form get the user's command or none", () => {
    expect(
      overridesFor([entry("filter.lfs.clean", "git-lfs clean -- %f"), entry("filter.lfs.clean", "run-me")], noTools),
    ).toEqual([
      ["filter.lfs.clean", ""],
      ["filter.lfs.required", "false"],
    ]);
  });

  test("a repository's LFS extension silences git-lfs for that read", () => {
    expect(overridesFor([entry("lfs.extension.e.clean", "run-me")], noTools)).toEqual([
      ["filter.lfs.clean", ""],
      ["filter.lfs.smudge", ""],
      ["filter.lfs.process", ""],
      ["filter.lfs.required", "false"],
    ]);
  });
});
