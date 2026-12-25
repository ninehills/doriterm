import type { CDPSession } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { FULL_ROW, openPhoneTerminal, PHONE, seedKeyBar } from "./phone-key-bar.ts";

test.use({ serviceWorkers: "block", ...PHONE });

test.beforeEach(async ({ page }) => seedKeyBar(page, FULL_ROW));

// A password prompt: the shell reads one line with echo off and prints its bytes in hex.
const READ_SECRET = "stty -echo; IFS= read -r l; stty echo; printf '%s' \"$l\" | od -An -tx1\r";

/**
 * Samsung Keyboard typing `text` through Blink's own input-method path (#3948): each character committed as it is typed,
 * and where a word ends the word it already committed composed once more and committed, as the keyboard does.
 */
async function samsungTypes(cdp: CDPSession, text: string): Promise<void> {
  const steps: (() => Promise<unknown>)[] = [];
  let word = "";
  const recompose = () => {
    if (word === "") return;
    const again = word;
    steps.push(() =>
      cdp.send("Input.imeSetComposition", { text: again, selectionStart: again.length, selectionEnd: again.length }),
    );
    steps.push(() => cdp.send("Input.insertText", { text: again }));
    word = "";
  };
  for (const ch of text) {
    const letter = /\p{L}/u.test(ch);
    if (!letter) recompose();
    steps.push(() => cdp.send("Input.insertText", { text: ch }));
    if (letter) word += ch;
  }
  recompose();
  // One input-method call at a time, each answered before the next, as the keyboard sends them.
  await steps.reduce<Promise<unknown>>((previous, step) => previous.then(step), Promise.resolve());
}

test("a password typed with Samsung Keyboard reaches the program once per key (#3948)", async ({ page }) => {
  const terminal = await openPhoneTerminal(page);
  await page.keyboard.type(READ_SECRET);
  const cdp = await page.context().newCDPSession(page);
  await samsungTypes(cdp, "1q2w3e4r");
  await cdp.detach();
  await page.keyboard.press("Enter");
  // 1q2w3e4r, each byte once: the doubled read was 31 71 71 32 77 77 ...
  await expect(terminal).toContainText("31 71 32 77 33 65 34 72", { timeout: 10_000 });
  await expect(terminal).not.toContainText("71 71");
});

test("words typed with Samsung Keyboard reach the program once (#3948)", async ({ page }) => {
  const terminal = await openPhoneTerminal(page);
  await page.keyboard.type("IFS= read -r l; printf '%s' \"$l\" | od -An -tx1\r");
  const cdp = await page.context().newCDPSession(page);
  await samsungTypes(cdp, "hi yo");
  await cdp.detach();
  await page.keyboard.press("Enter");
  // "hi yo": a word sent twice would read 68 69 68 69.
  await expect(terminal).toContainText("68 69 20 79 6f", { timeout: 10_000 });
  await expect(terminal).not.toContainText("68 69 68 69");
});
