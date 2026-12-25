import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { type ClipRect, type FakeGl, fakeOffscreenCanvas, makeEl, swapGlobals, wtermDist } from "./wterm-gpu-fakes.ts";

/**
 * What a frame of the installed (patched) @wterm/dom WebGL grid sends to the GPU is proportional to what changed in it,
 * not to the size of the atlas or the grid (#3664): a glyph seen for the first time uploads its own slot of the atlas,
 * not a 2048-pixel-wide band of it, and a frame where one row changed uploads that row's instances (and the rows the
 * cursor left and entered), not every row's. What the GPU holds after each frame is still what a fresh grid of the
 * same cells uploads, and every glyph drawn into the atlas is uploaded before a frame samples it.
 *
 * The workload is an agent streaming Korean into a 236x60 pane at 125%: four syllables never seen before each frame,
 * plus a one-row spinner. UPLOAD_BYTES_REPORT=1 prints the bytes per frame.
 */

const COLS = 236;
const ROWS = 60;
const INSTANCE_ROW_BYTES = COLS * 6 * 4;
const SPINNER = "\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f";
const METRICS = { charWidth: 8, rowHeight: 17, fontFamily: "monospace", fontSize: 13, lineHeight: "17px" };
const PALETTE = {
  fg: 0xffffff,
  bg: 0,
  cursor: 0xffffff,
  selectionBg: 0x3060a0,
  selectionFg: 0xffffff,
  ansi: Array.from({ length: 16 }, (_, i) => i * 0x101010),
};

interface Cell {
  readonly char: number;
  readonly width: number;
  readonly flags: number;
  readonly fg: number;
  readonly bg: number;
}
type Cursor = {
  readonly row: number;
  readonly col: number;
  readonly shape: string;
  readonly visible: boolean;
  readonly focused: boolean;
};
type Run = { readonly row: number; readonly from: number; readonly to: number };
interface Atlas {
  readonly height: number;
  readonly slotW: number;
  readonly slotH: number;
  readonly pad: number;
}
interface Grid {
  /** The shared context: its trim timer outlives the test unless the test clears it. */
  readonly ctx: { readonly trimTimer: ReturnType<typeof setTimeout> | null };
  readonly atlas: Atlas;
  readonly instances: { readonly bytes: Uint8Array };
  configure(cols: number, rows: number, metrics: object, palette: object): boolean;
  updateRow(core: Screen, row: number): void;
  setCursor(cursor: Cursor | null): void;
  setSelection(runs: readonly Run[]): void;
  draw(): void;
  destroy(): void;
}

const BLANK: Cell = { char: 32, width: 1, flags: 0, fg: 256, bg: 256 };

/** The cells a core holds, as the grid reads them. */
class Screen {
  readonly cells: Cell[][] = Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => BLANK));
  getCell(row: number, col: number): Cell {
    return this.cells[row]?.[col] ?? BLANK;
  }
  put(row: number, col: number, char: number, width: number): void {
    const line = this.cells[row];
    if (!line) return;
    line[col] = { char, width, flags: col % 7 === 0 ? 0x01 : 0, fg: 7, bg: 256 };
    if (width === 2) line[col + 1] = { char: 0, width: 0, flags: 0, fg: 7, bg: 256 };
  }
}

let restoreGlobals = () => {};
afterEach(() => restoreGlobals());

/**
 * A grid on a module instance of its own with every row of `screen` written and drawn, its context, the glyph clips its
 * atlas drew, and a twin grid on the same context that was given the same rows.
 */
async function setup(tag: string, screen: Screen): Promise<{ grid: Grid; twin: Grid; gl: FakeGl; clips: ClipRect[] }> {
  const made: { gl: FakeGl; fire(type: string): void }[] = [];
  const clips: ClipRect[] = [];
  restoreGlobals = swapGlobals({
    window: { devicePixelRatio: 1.25 },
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
    OffscreenCanvas: fakeOffscreenCanvas(made, clips),
  });
  const { GpuGrid } = (await import(`${join(wtermDist, "gpu-renderer.js")}?${tag}`)) as {
    GpuGrid: { create(): Grid | null };
  };
  const fresh = (): Grid => {
    const grid = GpuGrid.create();
    if (grid === null) throw new Error("expected a grid on the shared context");
    grid.configure(COLS, ROWS, METRICS, PALETTE);
    return grid;
  };
  const grid = fresh();
  const twin = fresh();
  const context = made[0];
  if (context === undefined) throw new Error("expected the shared context");
  // A 236x60 frame grows the shared target, so its idle trim would run after the globals are put back and reach for an
  // OffscreenCanvas that is no longer there, failing whichever test runs then.
  const restore = restoreGlobals;
  restoreGlobals = () => {
    if (grid.ctx.trimTimer !== null) clearTimeout(grid.ctx.trimTimer);
    restore();
  };
  for (const each of [grid, twin]) {
    for (let row = 0; row < ROWS; row++) each.updateRow(screen, row);
    each.draw();
  }
  return { grid, twin, gl: context.gl, clips };
}

/**
 * The twin's instance buffer once every row is written again and drawn with the same cursor and selection: a frame
 * where every row changed uploads them all, so this is what the GPU must hold after an incremental frame too. (A wide
 * glyph's second cell keeps the colours it had before, so a grid given another history is no reference.)
 */
function reference(twin: Grid, screen: Screen, cursor: Cursor | null, selection: readonly Run[]): Uint8Array {
  for (let row = 0; row < ROWS; row++) twin.updateRow(screen, row);
  twin.setCursor(cursor);
  twin.setSelection(selection);
  twin.draw();
  return twin.instances.bytes;
}

/** Every glyph clip drawn since `from` lies inside one upload made since `since`, read from the same place in the canvas. */
function expectGlyphsUploaded(gl: FakeGl, clips: readonly ClipRect[], from: number, since: number): void {
  const uploads = gl.texUploads.slice(since);
  for (const u of uploads) expect([u.skipPixels, u.skipRows]).toEqual([u.x, u.y]);
  for (const c of clips.slice(from)) {
    const inside = uploads.some(
      (u) => c.x >= u.x && c.y >= u.y && c.x + c.width <= u.x + u.width && c.y + c.height <= u.y + u.height,
    );
    expect(inside).toBe(true);
  }
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
/** The `q` quantile of `xs`. */
const p = (xs: readonly number[], q: number) => xs.toSorted((a, b) => a - b)[Math.floor((xs.length - 1) * q)] ?? 0;

test("streaming new Hangul with a spinner uploads bytes in proportion to the new glyphs and changed rows", async () => {
  const screen = new Screen();
  const { grid, twin, gl, clips } = await setup("stream", screen);
  const tex: number[] = [];
  const buf: number[] = [];
  let row = 0;
  let col = 0;
  let next = 0xac00;
  for (let frame = 0; frame < 300; frame++) {
    const { height } = grid.atlas;
    const touched = new Set<number>([row, ROWS - 1]);
    for (let i = 0; i < 4; i++) {
      if (col + 2 > COLS) {
        row++;
        col = 0;
        touched.add(row);
      }
      screen.put(row, col, next++, 2);
      col += 2;
    }
    screen.put(ROWS - 1, 0, SPINNER.codePointAt(frame % SPINNER.length) ?? 32, 1);
    const cursor: Cursor = { row, col, shape: "block", visible: true, focused: true };
    const clipsBefore = clips.length;
    const uploadsBefore = gl.texUploads.length;
    const texBefore = gl.texBytes;
    const bufBefore = gl.bufferBytes;
    for (const r of touched) grid.updateRow(screen, r);
    grid.setCursor(cursor);
    grid.draw();
    tex.push(gl.texBytes - texBefore);
    buf.push(gl.bufferBytes - bufBefore);
    expectGlyphsUploaded(gl, clips, clipsBefore, uploadsBefore);
    // A frame that grew the atlas made a new texture, which takes the rows its slots fill: the bounds hold for the rest.
    if (grid.atlas.height === height) {
      const a = grid.atlas;
      const slots = sum(clips.slice(clipsBefore).map((c) => Math.round((c.width - 2 * a.pad) / a.slotW)));
      expect(tex.at(-1)).toBeLessThanOrEqual(slots * (a.slotW + 2 * a.pad) * a.slotH * 4);
      // The rows written this frame, and the cursor's row before and after it.
      expect(buf.at(-1)).toBeLessThanOrEqual((touched.size + 1) * INSTANCE_ROW_BYTES);
    }
    if (frame % 50 === 49) expect(grid.instances.bytes).toEqual(reference(twin, screen, cursor, []));
  }
  if (Bun.env["UPLOAD_BYTES_REPORT"] === "1") {
    console.log(
      `UPLOAD_BYTES frames=${String(tex.length)} atlas mean=${String(Math.round(sum(tex) / tex.length))} p50=${String(p(tex, 0.5))} max=${String(p(tex, 1))} total=${String(sum(tex))}` +
        ` | instances mean=${String(Math.round(sum(buf) / buf.length))} p50=${String(p(buf, 0.5))} max=${String(p(buf, 1))} total=${String(sum(buf))}`,
    );
  }
  grid.destroy();
  twin.destroy();
});

test("a moved cursor and a changed or cleared selection upload only the rows they touch, and leave none stale", async () => {
  const screen = new Screen();
  for (let c = 0; c < 40; c++) screen.put(5, c, 0x61 + (c % 26), 1);
  const { grid, twin, gl } = await setup("cursor-selection", screen);
  const steps: { cursor: Cursor; selection: readonly Run[]; rows: number }[] = [
    { cursor: { row: 5, col: 3, shape: "block", visible: true, focused: true }, selection: [], rows: 2 },
    { cursor: { row: 9, col: 0, shape: "bar", visible: true, focused: true }, selection: [], rows: 2 },
    {
      cursor: { row: 9, col: 0, shape: "bar", visible: true, focused: false },
      selection: [{ row: 5, from: 2, to: 9 }],
      rows: 2,
    },
    {
      cursor: { row: 9, col: 0, shape: "bar", visible: true, focused: false },
      selection: [
        { row: 5, from: 2, to: 9 },
        { row: 6, from: 0, to: 4 },
      ],
      rows: 2,
    },
    { cursor: { row: 20, col: 1, shape: "underline", visible: true, focused: true }, selection: [], rows: 4 },
    { cursor: { row: 20, col: 1, shape: "underline", visible: false, focused: true }, selection: [], rows: 1 },
  ];
  for (const step of steps) {
    const before = gl.bufferBytes;
    grid.setCursor(step.cursor);
    grid.setSelection(step.selection);
    grid.draw();
    expect(gl.bufferBytes - before).toBeLessThanOrEqual(step.rows * INSTANCE_ROW_BYTES);
    expect(grid.instances.bytes).toEqual(reference(twin, screen, step.cursor, step.selection));
  }
  grid.destroy();
  twin.destroy();
});
