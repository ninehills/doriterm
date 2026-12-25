import { expect, test } from "bun:test";
import { readRootOf } from "./markdown-links.ts";

test("a Markdown file under the folder its opener named reads images from that folder", () => {
  expect(readRootOf("/w/repo/docs/README.md", "/w/repo")).toEqual({ kind: "folder", folder: "/w/repo" });
  expect(readRootOf("/w/repo/docs/README.md", "/w/repo/")).toEqual({ kind: "folder", folder: "/w/repo/" });
  expect(readRootOf("~/r/a.md", "~/r")).toEqual({ kind: "folder", folder: "~/r" });
});

test("a Markdown file with no folder, or outside the one named, reads images from its own project", () => {
  expect(readRootOf("/w/repo/docs/README.md", "/elsewhere")).toEqual({
    kind: "project",
    file: "/w/repo/docs/README.md",
  });
  expect(readRootOf("~/r/a.md", undefined)).toEqual({ kind: "project", file: "~/r/a.md" });
  expect(readRootOf("~/r/a.md", "")).toEqual({ kind: "project", file: "~/r/a.md" });
  expect(readRootOf("/w/repo2/a.md", "/w/repo")).toEqual({ kind: "project", file: "/w/repo2/a.md" });
});
