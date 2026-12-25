import { describe, expect, test } from "bun:test";
import { mergeAtDoor } from "../src/dangling.ts";
import { hashOf, signCard } from "../src/records/codec.ts";
import type { Signed } from "../src/records/types.ts";
import { A, aB, admitOf, B, C, cardBody, F, MESH, reason, record } from "./fixtures/door-set.ts";
import { keyOf } from "./fixtures/signed.ts";

const X = keyOf("X3");
const base: readonly Signed[] = [F, aB];
const admitByB = (card: Signed): Signed =>
  record({ type: "admit", by: B.pub, n: 1, prev: [hashOf(aB)], subject: { card } }, B);
const honest = admitOf(signCard(cardBody(C, MESH, A.pub, 11), C.secret), 3, [hashOf(aB)]);

describe("a card nonce is spent only by a verified card of its own inviter", () => {
  test("an inviter with no nonce on record admits a card whose nonce another inviter used", () => {
    expect(reason(admitByB(signCard(cardBody(X, MESH, B.pub, 11), X.secret)), [...base, honest])).toBeUndefined();
  });

  test("an admit whose card does not verify is refused and spends no nonce of anyone's", () => {
    const unverified = admitByB(signCard(cardBody(X, MESH, B.pub, 11), B.secret));
    const merged = mergeAtDoor(base, [], [unverified, honest]);
    expect(merged.refused).toEqual([{ record: unverified, reason: "bad card" }]);
    expect(merged.added).toEqual([honest]);
    const later = admitByB(signCard(cardBody(X, MESH, B.pub, 11), X.secret));
    expect(reason(later, merged.stored)).toBeUndefined();
  });
});
