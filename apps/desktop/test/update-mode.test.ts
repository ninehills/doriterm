import { expect, test } from "bun:test";
import { updatesOn } from "../src/main/update-mode.ts";

test("a packaged launch watches for updates unless its environment says exactly off (#3997)", () => {
  expect([{}, { DORITERM_UPDATES: "" }, { DORITERM_UPDATES: "0" }, { DORITERM_UPDATES: "off" }].map(updatesOn)).toEqual(
    [true, true, true, false],
  );
});
