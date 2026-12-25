import { dirname, join } from "node:path";

/**
 * The installed (patched) @wterm/dom InputHandler on an Android touch screen, built from its prototype around a stand-in
 * field, as in korean-key-order.test.ts: the replays drive its own listeners with the events Chrome on Android sends.
 */
const input = join(dirname(Bun.resolveSync("@wterm/dom", import.meta.dir)), "input.js");
const { InputHandler } = (await import(input)) as { InputHandler: { prototype: object } };

export interface Handler {
  handleKeyDown(event: object): void;
  handleKeyUp(event: object): void;
  handleInput(event: object): void;
  handleCompositionStart(): void;
  handleCompositionEnd(event: { data: string }): void;
  textarea: { value: string };
}

export function touchHandler(sent: string[]): Handler {
  const style: Record<string, unknown> = {};
  style["setProperty"] = (name: string, value: string) => (style[name] = value);
  style["removeProperty"] = (name: string) => delete style[name];
  const fields = {
    composing: false,
    recentCompositionCommit: null,
    takenComposition: null,
    localSent: "",
    localPreedit: "",
    keyboardWord: "",
    keyboardRun: "",
    recomposedWord: null,
    keyedText: null,
    koreanKeyEdit: false,
    koreanKeyEditTimer: 0,
    unkeyedLetterTimer: 0,
    suppressNextTouchDeleteInput: false,
    focused: true,
    suppressedKeyUps: new Set<string>(),
    pressedModifiers: new Set<string>(),
    deliveredKeys: new Set<string>(),
    tabExitArmed: false,
    touchPrimary: true,
    element: { querySelector: () => null },
    textarea: { value: "\u200b", style, scrollLeft: 0, scrollWidth: 0, setSelectionRange: () => undefined },
    onData: (data: string) => sent.push(data),
    getBridge: () => null,
    getCellSize: () => ({ charWidth: 8, rowHeight: 16 }),
    prepareComposition: () => undefined,
  };
  return Object.assign(Object.create(InputHandler.prototype), fields);
}

/** A keydown or keyup as Chrome on Android reports it: an input method's key is keyCode 229, key "Unidentified". */
export function key(code: string, named: { key: string; keyCode: number } = { key: "Unidentified", keyCode: 229 }) {
  return {
    ...named,
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    getModifierState: () => false,
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
  };
}
