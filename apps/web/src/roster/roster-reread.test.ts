import { LAYOUT_DOC, ORDER_DOC, PINS_DOC, storedPins } from "@doriface/protocol/layout";
import { UI_DOC } from "@doriface/protocol/panels";
import { expect, test } from "bun:test";
import { FakeCore, space } from "./fake-core.test-support.ts";
import { Roster } from "./roster.ts";
import { spaceIds, until } from "./roster-wait.test-support.ts";

/** A roster whose timers the test holds and fires by hand, so no wall clock decides when a re-read runs. */
function heldRoster(core: FakeCore) {
  const held: { readonly run: () => void; readonly inMs: number }[] = [];
  const roster = new Roster(core.connection(), {
    every: () => () => undefined,
    whenVisible: () => () => undefined,
    schedule: (run, inMs) => (held.push({ run, inMs }), () => undefined),
    now: () => 1_000,
  });
  const stop = roster.subscribe(() => undefined);
  return { roster, held, stop };
}

test("a first layout read that fails is read again by itself, with no doc event and no gap (#2443)", async () => {
  const core = new FakeCore();
  core.setDoc(LAYOUT_DOC, { spaces: [space("s1")] }, null, true);
  // The first read after a reload fails once; nothing else writes the document, so no doc event or gap follows.
  core.failDocGets = 1;
  const { roster, held, stop } = heldRoster(core);

  await until(roster, () => roster.docs.stateOf(null)?.phase === "unavailable", "the failed first read");
  expect(held).toHaveLength(1);
  const [reread] = held;
  if (reread === undefined) throw new Error("no re-read was scheduled");
  expect(reread.inMs).toBeGreaterThan(0);
  reread.run();
  await until(roster, () => spaceIds(roster, null)?.includes("s1") === true, "the layout read again");
  expect(core.feeds).toHaveLength(1);
  stop();
});

test("the pins, ui and machine-order documents are read again after their first reads fail, as the layout is", async () => {
  const core = new FakeCore();
  core.setDoc(LAYOUT_DOC, { spaces: [space("s1")] }, null, true);
  core.setDoc(PINS_DOC, { pinned_tabs: ["tb-1"] }, null, true);
  core.setDoc(UI_DOC, {}, null, true);
  core.setDoc(ORDER_DOC, { machines: ["bee-id"] }, null, true);
  core.failDocGets = 4;
  const { roster, held, stop } = heldRoster(core);

  const failed = (): boolean =>
    [roster.docs, roster.pins, roster.ui].every((docs) => docs.stateOf(null)?.phase === "unavailable") &&
    roster.snapshot.order.phase === "unavailable";
  await until(roster, failed, "all four first reads failing");
  expect(held).toHaveLength(4);
  for (const { run } of held.splice(0)) run();

  const ready = (): boolean =>
    [roster.docs, roster.pins, roster.ui].every((docs) => docs.stateOf(null)?.phase === "ready") &&
    roster.snapshot.order.phase === "ready";
  await until(roster, ready, "every document read again");
  expect([...storedPins(roster.pins.kept(null) ?? null)]).toEqual(["tb-1"]);
  expect(spaceIds(roster, null)).toEqual(["s1"]);
  stop();
});

test("a re-read due after the roster stopped being used does not read (#2443)", async () => {
  const core = new FakeCore();
  core.setDoc(LAYOUT_DOC, { spaces: [space("s1")] }, null, true);
  core.failDocGets = 1;
  const { roster, held, stop } = heldRoster(core);

  await until(roster, () => roster.docs.stateOf(null)?.phase === "unavailable", "the failed first read");
  stop();
  const reads = core.calls.filter((call) => call === "doc.get").length;
  for (const { run } of held.splice(0)) run();
  expect(core.calls.filter((call) => call === "doc.get")).toHaveLength(reads);
});
