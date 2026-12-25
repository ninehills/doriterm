import { describe, expect, test } from "bun:test";
import { type TextAtScale, textProblems } from "../scripts/perf/text-at-scale.ts";

// Windows at 175%: a 15.4 CSS px cell and a 16.57 CSS px row are 27 and 29 device pixels.
const onGrid: TextAtScale = {
  devicePixelRatio: 1.75,
  sampleShown: true,
  cellDevicePx: 27,
  rowDevicePx: 29,
  rowTopOffGrid: 0,
  fonts: { latin: [{ family: "JetBrains Mono", postScriptName: "JetBrainsMono-Regular", glyphs: 40 }] },
};

describe("text at a display scale", () => {
  test("a grid of whole device pixels with the sample on screen has no problem", () => {
    expect(textProblems(onGrid)).toEqual([]);
  });

  test("a row a LayoutUnit's truncation short of its native height is still on the grid", () => {
    expect(textProblems({ ...onGrid, rowDevicePx: 29 - 1.75 / 64, rowTopOffGrid: 1.75 / 64 })).toEqual([]);
  });

  test("the screenshot of a terminal that does not show the sample fails", () => {
    expect(textProblems({ ...onGrid, sampleShown: false })).toEqual(["the text sample is not on screen"]);
  });

  test("a cell or a row between two device pixels fails, and so does a row that starts between them", () => {
    expect(textProblems({ ...onGrid, cellDevicePx: 26.95, rowDevicePx: 28.5, rowTopOffGrid: 0.49 })).toEqual([
      "a cell is 26.95 device px, not a whole number",
      "a row is 28.5 device px, not a whole number",
      "a row starts 0.49 device px off the grid",
    ]);
  });

  test("a terminal with no laid-out cell fails rather than passing as zero", () => {
    expect(textProblems({ ...onGrid, cellDevicePx: 0, rowDevicePx: 0 })).toEqual([
      "a cell is 0 device px, not a whole number",
      "a row is 0 device px, not a whole number",
    ]);
  });
});
