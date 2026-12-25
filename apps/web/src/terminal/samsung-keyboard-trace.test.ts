import { expect, test } from "bun:test";
import { touchHandler } from "./android-ime-harness.ts";
import { replayTrace } from "./keyboard-trace-replay.ts";

// Recorded by the #3948 reporter on Android Chrome 158 with Samsung Keyboard, typing 1q2w3e4r on the keyboard trace page
// (https://github.com/sisyphuslabs/doriterm/issues/3948#issuecomment-7794174116).
const trace = await Bun.file(new URL("./fixtures/samsung-keyboard-3948.trace.txt", import.meta.url)).text();

test("Samsung Keyboard's recorded 1q2w3e4r reaches the program once (#3948)", () => {
  const sent: string[] = [];
  replayTrace(touchHandler(sent), trace);
  expect(sent.join("")).toBe("1q2w3e4r");
});
