import { expect, test } from "bun:test";
import { type Handler, key, touchHandler } from "./android-ime-harness.ts";

/**
 * The installed (patched) @wterm/dom InputHandler on an Android tablet with a hardware keyboard, which Gboard types into
 * with composition events (#3714). Recorded on the device, Gboard keeps composing a syllable in a plain field, but ends
 * its composition at once when the page rewrites the text it composes in, so each jamo is committed alone. The input
 * method below follows that rule (android-ime-harness.ts builds the handler).
 */

/** Gboard on a hardware keyboard: each jamo, and the text it shows while it keeps composing them (`shown`). */
function gboardTypes(handler: Handler, jamo: readonly string[], shown: readonly string[]): void {
  const field = handler.textarea;
  let composing = false;
  let preedit = "";
  jamo.forEach((letter, index) => {
    handler.handleKeyDown(key(`Key${index}`));
    let rewritten = false;
    if (composing) {
      field.value = field.value.slice(0, field.value.length - preedit.length);
      preedit = shown[index] ?? letter;
    } else {
      const before = field.value;
      handler.handleCompositionStart();
      rewritten = field.value !== before;
      composing = true;
      preedit = letter;
    }
    field.value += preedit;
    handler.handleInput({ inputType: "insertCompositionText", data: preedit, isComposing: true });
    handler.handleKeyUp(key(`Key${index}`));
    if (rewritten) {
      composing = false;
      handler.handleCompositionEnd({ data: preedit });
    }
  });
  if (composing) handler.handleCompositionEnd({ data: preedit });
}

test("a syllable Gboard composes on a hardware keyboard is sent whole, not jamo by jamo (#3714)", () => {
  const sent: string[] = [];
  const handler = touchHandler(sent);
  gboardTypes(handler, ["ㅎ", "ㅏ", "ㄴ", "ㄱ", "ㅡ", "ㄹ"], ["ㅎ", "하", "한", "한ㄱ", "한그", "한글"]);
  expect(sent.join("")).toBe("한글");
});
