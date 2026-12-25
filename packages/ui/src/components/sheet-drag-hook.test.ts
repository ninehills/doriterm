import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useSheetDrag } from "./sheet-drag.ts";

// A hand-rolled DOM, as edge-swipe-back-hook.test.tsx does in apps/web: no happy-dom, only the
// surface useSheetDrag touches — listener sets, style writes, capture, and the Done button.

class FakeNode {
  readonly listeners = new Map<string, Set<(event: Event) => void>>();
  parentElement: FakeElement | null = null;
  addEventListener = (type: string, fn: (event: Event) => void): void => {
    const set = this.listeners.get(type) ?? new Set();
    set.add(fn);
    this.listeners.set(type, set);
  };
  removeEventListener = (type: string, fn: (event: Event) => void): void => void this.listeners.get(type)?.delete(fn);
  dispatchEvent(event: Event): void {
    if (event.target === null) Object.defineProperty(event, "target", { value: this, configurable: true });
    for (const fn of this.listeners.get(event.type) ?? []) fn(event);
  }
}

class FakeElement extends FakeNode {
  readonly nodeType = 1;
  readonly tagName: string;
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string | undefined> = {};
  offsetHeight = 500;
  doneClicks = 0;
  ownerDocument = { defaultView: {} };
  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }
  setPointerCapture = (): void => {};
  getBoundingClientRect = (): DOMRect => ({ top: 0, left: 0, width: 390, height: 500 }) as unknown as DOMRect;
  hasAttribute = (): boolean => false;
  getAttribute = (): string | null => null;
  querySelector = (selector: string): { click: () => void } | null =>
    selector === "[data-sheet-done]" ? { click: () => void this.doneClicks++ } : null;
  closest = (selector: string): FakeElement | null =>
    selector === "button" && this.tagName === "BUTTON" ? this : null;
}

interface PressInit {
  readonly pointerId: number;
  readonly clientY: number;
  readonly timeStamp: number;
  readonly button?: number;
}

class FakePointerEvent extends Event {
  readonly pointerId: number;
  readonly clientY: number;
  override readonly timeStamp: number;
  constructor(type: string, init: PressInit) {
    super(type);
    this.pointerId = init.pointerId;
    this.clientY = init.clientY;
    this.timeStamp = init.timeStamp;
  }
}

const GLOBALS = ["Element", "MutationObserver"] as const;

let handler: ((event: ReactPointerEvent<HTMLElement>) => void) | undefined;
let row: FakeElement;
let sheet: FakeElement;

function Probe({ popup }: { readonly popup: RefObject<HTMLElement | null> }): null {
  handler = useSheetDrag(popup);
  return null;
}

const mount = (): void => {
  renderToStaticMarkup(createElement(Probe, { popup: { current: sheet } as unknown as RefObject<HTMLElement | null> }));
};

const count = (el: FakeElement, type: string): number => el.listeners.get(type)?.size ?? 0;

const down = (id: number, y: number, t: number): void =>
  handler?.({
    button: 0,
    pointerId: id,
    clientY: y,
    timeStamp: t,
    currentTarget: row,
    target: row,
  } as unknown as ReactPointerEvent<HTMLElement>);

const fire = (type: string, id: number, y: number, t: number): void =>
  row.dispatchEvent(new FakePointerEvent(type, { pointerId: id, clientY: y, timeStamp: t }));

describe("useSheetDrag interrupted multi-pointer drags (#3032)", () => {
  beforeEach(() => {
    row = new FakeElement("div");
    sheet = new FakeElement("div");
    Object.assign(globalThis, {
      Element: FakeElement,
      MutationObserver: class {
        observe = (): void => {};
        disconnect = (): void => {};
      },
    });
  });

  afterEach(() => {
    for (const key of GLOBALS) Reflect.deleteProperty(globalThis, key);
  });

  test("a second pointer's press and lift mid-drag neither settles the sheet nor ends the first drag", async () => {
    await mount();

    down(1, 100, 0);
    fire("pointermove", 1, 300, 50);
    expect(sheet.style["transform"]).toBe("translateY(200px)");

    down(2, 150, 60); // a second pointer presses the title row mid-drag
    fire("pointerup", 2, 150, 70); // ...and lifts: the first drag must be untouched

    expect(sheet.style["transform"]).toBe("translateY(200px)"); // not settled back, not dismissed
    fire("pointermove", 1, 400, 200); // the first pointer still drags after a dwell
    expect(sheet.style["transform"]).toBe("translateY(300px)");
    fire("pointerup", 1, 400, 210); // dragged 300 of 500, slowly: dismissed by distance
    expect(sheet.doneClicks).toBe(1);
    expect(count(row, "pointermove")).toBe(0);
    expect(count(row, "pointerup")).toBe(0);
    expect(count(row, "pointercancel")).toBe(0);
  });

  test("repeated second-pointer interruptions accumulate no listeners and the first drag still completes", async () => {
    await mount();

    down(1, 100, 0);
    for (let i = 0; i < 5; i += 1) {
      down(10 + i, 100, 100 + i);
      fire("pointerup", 10 + i, 100, 110 + i);
    }
    expect(count(row, "pointermove")).toBe(1);
    expect(count(row, "pointerup")).toBe(1);
    expect(count(row, "pointercancel")).toBe(1);

    fire("pointermove", 1, 200, 500);
    expect(sheet.style["transform"]).toBe("translateY(100px)");
    fire("pointerup", 1, 200, 600); // dragged 100 of 500: settles back
    expect(sheet.doneClicks).toBe(0);
    expect(sheet.style["transform"]).toBe("");
    expect(count(row, "pointermove")).toBe(0);
    expect(count(row, "pointerup")).toBe(0);
    expect(count(row, "pointercancel")).toBe(0);
  });

  test("a full single-pointer drag past a third of the sheet dismisses through its own Done", async () => {
    await mount();

    down(1, 100, 0);
    fire("pointermove", 1, 400, 300); // a slow drag: the velocity window sees no motion
    expect(sheet.style["transform"]).toBe("translateY(300px)");
    fire("pointerup", 1, 400, 310);
    expect(sheet.doneClicks).toBe(1);
    expect(sheet.style["transition"]).toBe("");
  });

  test("a pointercancel settles the sheet back without dismissing, and a later drag works", async () => {
    await mount();

    down(1, 100, 0);
    fire("pointermove", 1, 400, 100);
    fire("pointercancel", 1, 400, 150);
    expect(sheet.doneClicks).toBe(0);
    expect(sheet.style["transform"]).toBe("");
    expect(count(row, "pointermove")).toBe(0);
    expect(count(row, "pointerup")).toBe(0);
    expect(count(row, "pointercancel")).toBe(0);

    down(9, 100, 300); // a fresh drag after the cancel
    fire("pointermove", 9, 200, 600); // slow: the velocity window sees no motion
    expect(sheet.style["transform"]).toBe("translateY(100px)");
    fire("pointerup", 9, 200, 610);
    expect(sheet.doneClicks).toBe(0);
    expect(sheet.style["transform"]).toBe("");
  });

  test("a press on the Done button or with a non-left button starts no drag", async () => {
    await mount();

    const button = new FakeElement("button");
    handler?.({
      button: 0,
      pointerId: 1,
      clientY: 100,
      timeStamp: 0,
      currentTarget: row,
      target: button,
    } as unknown as ReactPointerEvent<HTMLElement>);
    handler?.({
      button: 2,
      pointerId: 1,
      clientY: 100,
      timeStamp: 0,
      currentTarget: row,
      target: row,
    } as unknown as ReactPointerEvent<HTMLElement>);
    expect(count(row, "pointermove")).toBe(0);
    expect(count(row, "pointerup")).toBe(0);
    expect(count(row, "pointercancel")).toBe(0);
  });
});
