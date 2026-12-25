import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { type FakeGl, fakeOffscreenCanvas, makeEl, swapGlobals, wtermDist as dist } from "./wterm-gpu-fakes.ts";

/**
 * The installed (patched) @wterm/dom GlyphAtlas uploads to its texture only the glyph slots drawn since the last bind,
 * one rectangle for each slot row's new glyphs, not the whole canvas or a band of its full width (#3664): each upload
 * skips to that rectangle of the canvas (UNPACK_SKIP_PIXELS / UNPACK_SKIP_ROWS), writes it at the same place in the
 * texture, and puts the skips back to zero. A texture is made zeroed, as a cleared canvas is, so a new or cleared atlas
 * uploads nothing until glyphs are drawn, and one that grew uploads only the rows its slots fill.
 */
const { GpuGrid } = (await import(join(dist, "gpu-renderer.js"))) as { GpuGrid: { create(): Grid | null } };

interface Grid {
  configure(cols: number, rows: number, metrics: object, palette: object): boolean;
  destroy(): void;
}

interface Atlas {
  readonly gl: FakeGl;
  readonly height: number;
  readonly slotH: number;
  readonly slotsPerRow: number;
  readonly slotStride: number;
  readonly nextSlot: number;
  slot(text: string, bold: boolean, italic: boolean, wide: boolean): number;
  clear(): void;
  bind(unit: number): void;
}

let restore: () => void = () => {};
let grid: Grid | null = null;

beforeEach(() => {
  restore = swapGlobals({
    window: { devicePixelRatio: 1 },
    document: {
      createElement: () => ({
        ...makeEl(),
        width: 0,
        height: 0,
        getContext: () => ({ drawImage() {} }),
        append() {},
        getBoundingClientRect: () => ({ top: 0 }),
      }),
      body: { appendChild() {} },
      fonts: { status: "loaded" },
    },
    OffscreenCanvas: fakeOffscreenCanvas([]),
  });
});

afterEach(() => {
  grid?.destroy();
  grid = null;
  restore();
});

let fonts = 0;

/**
 * A new atlas, bound once (which uploads nothing: its texture is made zeroed, as its canvas is). Atlases are shared by font, so each takes a
 * font of its own: one another test drew in would carry its glyphs over. The WebGL context is shared too, so its records
 * start empty here.
 */
function boundAtlas(): Atlas {
  grid = GpuGrid.create();
  if (!grid) throw new Error("expected GpuGrid");
  grid.configure(
    4,
    2,
    { charWidth: 7, rowHeight: 16, fontFamily: `atlas-upload-${String(fonts++)}`, fontSize: 13, lineHeight: "16px" },
    {
      fg: 0xffffff,
      bg: 0x000000,
      cursor: 0xffffff,
      selectionBg: 0xffffff,
      selectionFg: 0x000000,
      ansi: Array.from({ length: 16 }, () => 0),
    },
  );
  const atlas = Reflect.get(grid, "atlas") as Atlas;
  atlas.gl.uploads.length = 0;
  atlas.bind(0);
  expect(atlas.gl.uploads).toEqual([]);
  return atlas;
}

let drawn = 0;

/** Draws glyphs the atlas has not seen until its next free slot is the first of slot row `row`. */
function fillTo(atlas: Atlas, row: number): void {
  while (atlas.nextSlot < atlas.slotsPerRow * row) atlas.slot(`g${String(drawn++)}`, false, false, false);
}

function draw(atlas: Atlas, count: number): void {
  for (let i = 0; i < count; i++) atlas.slot(`g${String(drawn++)}`, false, false, false);
}

/** The uploads one slot row's rectangle at `y` makes: skip to it, write it, put the skips back. */
const rowUpload = (atlas: Atlas, y: number) => [
  `skip:${String(y)}`,
  `upload:${String(y)}+${String(atlas.slotH)}`,
  "skip:0",
];

test("a glyph drawn in a later slot row uploads its own slot alone, at its own place", () => {
  const atlas = boundAtlas();
  fillTo(atlas, 1);
  atlas.bind(0);
  atlas.gl.uploads.length = 0;
  atlas.gl.texUploads.length = 0;

  draw(atlas, 2);
  atlas.bind(0);
  const y = atlas.slotH;
  expect(atlas.gl.uploads).toEqual(rowUpload(atlas, y));
  expect(atlas.gl.texUploads).toEqual([
    { x: 0, y, width: atlas.slotStride * 2, height: atlas.slotH, skipPixels: 0, skipRows: y },
  ]);
});

test("glyphs drawn in several slot rows before a bind upload one rectangle for each row, once", () => {
  const atlas = boundAtlas();
  fillTo(atlas, 1);
  atlas.bind(0);
  atlas.gl.uploads.length = 0;

  draw(atlas, atlas.slotsPerRow * 2 + 1);
  atlas.bind(0);
  const y = atlas.slotH;
  expect(atlas.gl.uploads).toEqual([...rowUpload(atlas, y), ...rowUpload(atlas, 2 * y), ...rowUpload(atlas, 3 * y)]);
});

test("a bind with no glyph drawn since the last uploads nothing", () => {
  const atlas = boundAtlas();
  draw(atlas, 3);
  atlas.bind(0);
  atlas.gl.uploads.length = 0;

  atlas.bind(0);
  expect(atlas.gl.uploads).toEqual([]);
});

test("a cleared atlas uploads nothing, then only the glyphs drawn after it", () => {
  const atlas = boundAtlas();
  fillTo(atlas, 2);
  atlas.bind(0);
  atlas.gl.uploads.length = 0;

  atlas.clear();
  atlas.bind(0);
  expect(atlas.gl.uploads).toEqual([]);

  draw(atlas, 1);
  atlas.bind(0);
  expect(atlas.gl.uploads).toEqual(rowUpload(atlas, 0));
});

test("an atlas that grew uploads the rows its slots fill, not its new height", () => {
  const atlas = boundAtlas();
  const before = atlas.height;
  const rows = Math.floor(before / atlas.slotH);
  fillTo(atlas, rows);
  draw(atlas, 1);
  expect(atlas.height).toBe(before * 2);

  atlas.bind(0);
  const used = rows * atlas.slotH;
  expect(atlas.gl.uploads).toEqual(["skip:0", `upload:0+${String(used)}`, "skip:0", ...rowUpload(atlas, used)]);
});
