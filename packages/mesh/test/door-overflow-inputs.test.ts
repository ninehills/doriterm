import { describe, expect, test } from "bun:test";
import { hashOf, signCard, signRecord } from "../src/records/codec.ts";
import { MAX_RECORDS, type Signed } from "../src/records/types.ts";
import { A, aB, B, cardBody, MESH, reason, record, stored } from "./fixtures/door-set.ts";
import { keyOf } from "./fixtures/signed.ts";

const K = keyOf("K");
const atCap = (extra: readonly Signed[]): readonly Signed[] => [
  ...stored,
  ...extra,
  ...Array.from({ length: MAX_RECORDS - stored.length - extra.length }, (_, i) => ({ body: `filler ${i}`, sig: "" })),
];
const removal = (subject: string, prev: readonly string[]): Signed =>
  record({ type: "revoke", by: A.pub, n: 9, prev, subject: { signPubs: [subject], reason: "compromised" } });
const admitOfK = (signer: typeof K): Signed =>
  signRecord(
    {
      v: 2,
      mesh: MESH,
      type: "admit",
      by: A.pub,
      n: 3,
      prev: [hashOf(aB)],
      subject: { card: signCard(cardBody(K, MESH, A.pub, 40), signer.secret) },
    },
    A.secret,
  );

describe("past the cap, a removal fits only when every admission it relies on is read and verified", () => {
  test("a removal whose past reaches its subject only through records that do not parse takes no slot", () => {
    const log = atCap([]);
    const unreadable = log.at(-1) as Signed;
    expect(reason(removal(B.pub, [hashOf(unreadable)]), log)).toBe("mesh log full");
    expect(reason(removal(B.pub, [hashOf(aB)]), log)).toBeUndefined();
  });

  test("a removal of a key whose only admission carries a card that does not verify takes no slot", () => {
    const forged = admitOfK(A);
    expect(reason(removal(K.pub, [hashOf(forged)]), atCap([forged]))).toBe("mesh log full");
    const real = admitOfK(K);
    expect(reason(removal(K.pub, [hashOf(real)]), atCap([real]))).toBeUndefined();
  });
});
