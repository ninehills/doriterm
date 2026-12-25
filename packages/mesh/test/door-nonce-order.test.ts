import { describe, expect, test } from "bun:test";
import { mergeAtDoor } from "../src/dangling.ts";
import { hashOf, signCard } from "../src/records/codec.ts";
import type { Signed } from "../src/records/types.ts";
import { viewOf } from "../src/view/engine.ts";
import { A, aB, admitOf, B, C, cardBody, F, MESH, reason, record } from "./fixtures/door-set.ts";
import { FRESH, readmitFixture, SOLE } from "./fixtures/restore-records.ts";
import { keyOf } from "./fixtures/signed.ts";

const base: readonly Signed[] = [F, aB];
const X = keyOf("X2");
const cardC = signCard(cardBody(C, MESH, A.pub, 7), C.secret);
const admitC = admitOf(cardC, 3, [hashOf(aB)]);
const admitXSameNonce = record(
  {
    type: "admit",
    by: B.pub,
    n: 1,
    prev: [hashOf(aB)],
    subject: { card: signCard(cardBody(X, MESH, B.pub, 7), X.secret) },
  },
  B,
);
const revokeB = record({
  type: "revoke",
  by: A.pub,
  n: 4,
  prev: [hashOf(admitC)],
  subject: { signPubs: [B.pub], reason: "compromised" },
});
const hashes = (records: readonly Signed[]): string[] => records.map(hashOf).toSorted();

describe("an admit's card nonce is single-use per inviter, so arrival order never decides what is stored", () => {
  test("two hosts given the same admits from two inviters with one nonce, in either order, store the same set", () => {
    const first = mergeAtDoor(base, [], [admitC, admitXSameNonce, revokeB]);
    const second = mergeAtDoor(base, [], [admitXSameNonce, admitC, revokeB]);
    expect(first.refused).toEqual([]);
    expect(second.refused).toEqual([]);
    expect(second.dangling).toEqual([]);
    expect(hashes(second.stored)).toEqual(hashes(first.stored));
    const members = viewOf(second.stored).members;
    expect(members.has(C.pub)).toBe(true);
    expect(members.has(B.pub)).toBe(false);
  });

  test("another inviter's admit with a readmit's nonce does not stop that readmit", () => {
    const fresh = readmitFixture({ holder: A });
    const admitX = record(
      {
        type: "admit",
        by: B.pub,
        n: 1,
        prev: [hashOf(SOLE.at(-1) as Signed)],
        subject: { card: signCard(cardBody(X, MESH, B.pub, 5), X.secret) },
      },
      B,
    );
    const merged = mergeAtDoor(SOLE, [], [admitX, fresh]);
    expect(merged.refused).toEqual([]);
    expect(merged.added).toEqual([admitX, fresh]);
    expect(viewOf(merged.stored).members.has(FRESH.pub)).toBe(true);
  });

  test("the same inviter replaying a card it already admitted is refused", () => {
    const stored = [...base, admitC, revokeB];
    const again = admitOf(cardC, 5, [hashOf(revokeB)]);
    expect(reason(again, stored)).toBe("card nonce reused");
  });

  test("the same inviter admitting another card with a nonce it already used is refused", () => {
    const stored = [...base, admitC];
    const other = admitOf(signCard(cardBody(X, MESH, A.pub, 7), X.secret), 4, [hashOf(admitC)]);
    expect(reason(other, stored)).toBe("card nonce reused");
  });

  test("the holder of a readmit cannot admit another card with that readmit's nonce", () => {
    const readmit = readmitFixture();
    const stored = [...SOLE, readmit];
    const admitX = record(
      {
        type: "admit",
        by: B.pub,
        n: 3,
        prev: [hashOf(readmit)],
        subject: { card: signCard(cardBody(X, MESH, B.pub, 5), X.secret) },
      },
      B,
    );
    expect(reason(admitX, stored)).toBe("card nonce reused");
  });

  test("two holders publishing the same replacement are both stored", () => {
    const one = readmitFixture();
    const retry = readmitFixture({ holder: A });
    const merged = mergeAtDoor(SOLE, [], [one, retry]);
    expect(merged.refused).toEqual([]);
    expect(merged.added).toEqual([one, retry]);
  });
});
