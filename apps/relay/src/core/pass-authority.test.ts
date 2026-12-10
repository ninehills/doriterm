import { Database } from "bun:sqlite";
import {
  ed25519Signer,
  encodeProof,
  generateSigningKey,
  hostIdOf,
  proofMessage,
  toBase64Url,
} from "@doriface/relay-client";
import { describe, expect, test } from "bun:test";
import { parseRelayConfig } from "../config.ts";
import { PassAuthorityEngine } from "./pass-authority.ts";
import type { SqlPort } from "./sql.ts";

function memorySql(): { readonly db: Database; readonly sql: SqlPort } {
  const db = new Database(":memory:");
  const sql: SqlPort = {
    exec: (query, ...params) =>
      db.query(query).all(...(params as Parameters<ReturnType<Database["query"]>["all"]>)) as Record<string, unknown>[],
  };
  return { db, sql };
}

async function buildProof(options: {
  readonly pass: Uint8Array;
  readonly secretKey: Uint8Array;
  readonly relayOrigin: string;
  readonly role: "host" | "client";
  readonly target: string;
  readonly ts: number;
  readonly nonce?: Uint8Array;
}): Promise<string> {
  const signer = ed25519Signer(options.secretKey);
  const nonce = options.nonce ?? crypto.getRandomValues(new Uint8Array(16));
  const { body, message } = proofMessage({
    pass: options.pass,
    signPub: signer.publicKey,
    relayOrigin: options.relayOrigin,
    role: options.role,
    target: options.target,
    ts: options.ts,
    nonce,
  });
  const sig = await signer.sign(message);
  return toBase64Url(encodeProof(body, sig));
}

describe("PassAuthorityEngine", () => {
  test("issues passes persisted across SQLite reloads and verifies proofs with replay protection", async () => {
    const { db, sql } = memorySql();
    try {
      const config = parseRelayConfig({});
      const origin = "wss://dori.ninehills.tech";
      const nowMs = 1_750_000_000_000;
      const first = new PassAuthorityEngine(config.pass, sql);
      expect(first.healthFields()).toEqual({ passes: "on", kid: 1, accepted: [1] });

      const secret = generateSigningKey();
      const signer = ed25519Signer(secret);
      const hostId = await hostIdOf(signer.publicKey);
      const pass = first.issuePass(signer.publicKey, origin, nowMs);
      expect(pass?.byteLength).toBe(58);
      if (pass === undefined) throw new Error("expected pass");

      // Reload a fresh instance from the same SQLite DB to verify key persistence across restarts.
      const reloaded = new PassAuthorityEngine(config.pass, sql);
      const proof = await buildProof({
        pass,
        secretKey: secret,
        relayOrigin: origin,
        role: "host",
        target: hostId,
        ts: nowMs,
      });

      expect(reloaded.verifyProof(proof, origin, "host", hostId, nowMs)).toEqual({
        kind: "valid",
        proverHostId: hostId,
      });
      // Exact replay within 360s must be rejected.
      expect(reloaded.verifyProof(proof, origin, "host", hostId, nowMs + 1000)).toEqual({
        kind: "invalid",
        reason: "replay",
      });
      // Wrong origin fails MAC/signature check.
      const wrongOriginProof = await buildProof({
        pass,
        secretKey: secret,
        relayOrigin: "wss://other.example",
        role: "host",
        target: hostId,
        ts: nowMs,
      });
      expect(reloaded.verifyProof(wrongOriginProof, "wss://other.example", "host", hostId, nowMs)).toEqual({
        kind: "invalid",
        reason: "bad_mac",
      });
      // Clock skew beyond PROOF_WINDOW_S fails.
      const skewed = await buildProof({
        pass,
        secretKey: secret,
        relayOrigin: origin,
        role: "host",
        target: hostId,
        ts: nowMs + 121_000,
      });
      expect(reloaded.verifyProof(skewed, origin, "host", hostId, nowMs)).toEqual({
        kind: "invalid",
        reason: "clock_skew",
      });
    } finally {
      db.close();
    }
  });

  test("honors PASS_TTL_S=0, PASSES=off, and PASS_KEYS_UNAVAILABLE=1", async () => {
    const nowMs = 1_750_000_000_000;
    const origin = "wss://dori.ninehills.tech";
    const secret = generateSigningKey();
    const signer = ed25519Signer(secret);
    const hostId = await hostIdOf(signer.publicKey);

    const expiredEngine = new PassAuthorityEngine(parseRelayConfig({ PASS_TTL_S: "0" }).pass);
    const expiredPass = expiredEngine.issuePass(signer.publicKey, origin, nowMs);
    if (expiredPass === undefined) throw new Error("expected expired pass");
    const expiredProof = await buildProof({
      pass: expiredPass,
      secretKey: secret,
      relayOrigin: origin,
      role: "host",
      target: hostId,
      ts: nowMs,
    });
    expect(expiredEngine.verifyProof(expiredProof, origin, "host", hostId, nowMs)).toEqual({
      kind: "invalid",
      reason: "expired",
    });

    const offEngine = new PassAuthorityEngine(parseRelayConfig({ PASSES: "off" }).pass);
    expect(offEngine.healthFields()).toEqual({ passes: "off" });
    expect(offEngine.issuePass(signer.publicKey, origin, nowMs)).toBeUndefined();
    expect(offEngine.verifyProof(expiredProof, origin, "host", hostId, nowMs)).toEqual({ kind: "absent" });

    const unavailableEngine = new PassAuthorityEngine(parseRelayConfig({ PASS_KEYS_UNAVAILABLE: "1" }).pass);
    expect(unavailableEngine.issuePass(signer.publicKey, origin, nowMs)).toBeUndefined();
    expect(unavailableEngine.verifyProof(expiredProof, origin, "host", hostId, nowMs)).toEqual({ kind: "absent" });
  });
});
