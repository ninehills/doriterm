import {
  base32,
  fromBase64Url,
  MUX_HEADER_BYTES,
  muxHeader,
  MuxType,
  PASS_BYTES,
  passFields,
  PROOF_BYTES,
  proofMessage,
  type ProofRole,
  toBase64Url,
} from "@doriface/relay-client/wire";
import { ed25519 } from "@noble/curves/ed25519.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import type { PassPolicy } from "../config.ts";
import { type SqlPort, timingSafeEqual } from "./sql.ts";

const PASS_CONTEXT = "doriface-relay-pass-v1";
const PASS_VERSION = 1;
const PROOF_VERSION = 1;
const PASS_PREFIX_BYTES = 26;
const encoder = new TextEncoder();

export type ProofVerification =
  | { readonly kind: "absent" }
  | { readonly kind: "valid"; readonly proverHostId: string }
  | { readonly kind: "invalid"; readonly reason: string };

export interface PassHealthFields {
  readonly passes: "on" | "off" | "misconfigured";
  readonly kid?: number;
  readonly accepted?: readonly number[];
}

function computePassMac(key: Uint8Array, relayOrigin: string, prefix: Uint8Array): Uint8Array {
  const contextBytes = encoder.encode(`${PASS_CONTEXT}${relayOrigin}`);
  const message = new Uint8Array(contextBytes.byteLength + prefix.byteLength);
  message.set(contextBytes, 0);
  message.set(prefix, contextBytes.byteLength);
  return hmac(sha256, key, message);
}

export function encodePassFrame(relayNowMs: number, pass?: Uint8Array): Uint8Array<ArrayBuffer> {
  const payloadBytes = pass === undefined ? 8 : 8 + PASS_BYTES;
  const out = muxHeader(MuxType.Pass, 0, payloadBytes);
  new DataView(out.buffer).setBigUint64(MUX_HEADER_BYTES, BigInt(Math.floor(relayNowMs)));
  if (pass !== undefined) out.set(pass, MUX_HEADER_BYTES + 8);
  return out;
}

export class PassAuthorityEngine {
  readonly #policy: PassPolicy;
  readonly #keys = new Map<number, Uint8Array>();
  readonly #activeKid: number;
  readonly #replay = new Map<string, number>();

  constructor(policy: PassPolicy, sql?: SqlPort) {
    this.#policy = policy;
    if (policy.mode !== "on") {
      this.#activeKid = 0;
      return;
    }
    if (policy.configuredKeys !== undefined) {
      for (const [kid, secret] of policy.configuredKeys.keys) this.#keys.set(kid, secret);
      this.#activeKid = policy.configuredKeys.activeKid;
      return;
    }
    if (sql !== undefined) {
      const loaded = this.#loadOrCreateKey(sql);
      for (const [kid, secret] of loaded.keys) this.#keys.set(kid, secret);
      this.#activeKid = loaded.activeKid;
      return;
    }
    this.#keys.set(1, crypto.getRandomValues(new Uint8Array(32)));
    this.#activeKid = 1;
  }

  get enabled(): boolean {
    return this.#policy.mode === "on";
  }

  get keysUnavailable(): boolean {
    return this.#policy.keysUnavailable;
  }

  healthFields(): PassHealthFields {
    if (this.#policy.mode !== "on") return { passes: this.#policy.mode };
    const accepted = [...this.#keys.keys()].toSorted((a, b) => a - b);
    return { passes: "on", kid: this.#activeKid, accepted };
  }

  issuePass(signPub: Uint8Array, relayOrigin: string, nowMs: number): Uint8Array<ArrayBuffer> | undefined {
    if (this.#policy.mode !== "on" || this.#policy.keysUnavailable) return undefined;
    const key = this.#keys.get(this.#activeKid);
    if (key === undefined) return undefined;

    const issuedAt = Math.floor(nowMs / 1000);
    const expiresAt = issuedAt + this.#policy.ttlSeconds;
    const hostIdHash = sha256(signPub).subarray(0, 16);

    const pass = new Uint8Array(PASS_BYTES);
    const view = new DataView(pass.buffer);
    pass[0] = PASS_VERSION;
    pass[1] = this.#activeKid;
    view.setUint32(2, issuedAt);
    view.setUint32(6, expiresAt);
    pass.set(hostIdHash, 10);
    const mac = computePassMac(key, relayOrigin, pass.subarray(0, PASS_PREFIX_BYTES));
    pass.set(mac, PASS_PREFIX_BYTES);
    return pass;
  }

  verifyProof(
    proofParam: string | null | undefined,
    relayOrigin: string,
    role: ProofRole,
    target: string,
    nowMs: number,
  ): ProofVerification {
    if (proofParam === null || proofParam === undefined || proofParam === "") return { kind: "absent" };
    if (this.#policy.mode !== "on" || this.#policy.keysUnavailable) return { kind: "absent" };

    const raw = fromBase64Url(proofParam);
    if (raw === undefined || raw.byteLength !== PROOF_BYTES) return { kind: "invalid", reason: "length" };
    if (raw[0] !== PROOF_VERSION) return { kind: "invalid", reason: "proof_version" };

    const pass = raw.subarray(1, 1 + PASS_BYTES);
    const signPub = raw.subarray(1 + PASS_BYTES, 1 + PASS_BYTES + 32);
    const tsBig = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getBigUint64(1 + PASS_BYTES + 32);
    const nonce = raw.subarray(1 + PASS_BYTES + 40, 1 + PASS_BYTES + 56);
    const signature = raw.subarray(1 + PASS_BYTES + 56);

    const fields = passFields(pass);
    if (fields === undefined) return { kind: "invalid", reason: "pass_version" };

    const key = this.#keys.get(fields.kid);
    if (key === undefined) return { kind: "invalid", reason: "unknown_kid" };

    const nowSec = Math.floor(nowMs / 1000);
    if (nowSec >= fields.expiresAt) return { kind: "invalid", reason: "expired" };

    if (tsBig > BigInt(Number.MAX_SAFE_INTEGER)) return { kind: "invalid", reason: "clock_skew" };
    const ts = Number(tsBig);
    if (Math.abs(ts - nowMs) > this.#policy.proofWindowSeconds * 1000) {
      return { kind: "invalid", reason: "clock_skew" };
    }

    const expectedMac = computePassMac(key, relayOrigin, pass.subarray(0, PASS_PREFIX_BYTES));
    if (!timingSafeEqual(expectedMac, pass.subarray(PASS_PREFIX_BYTES))) {
      return { kind: "invalid", reason: "bad_mac" };
    }

    const digest = sha256(signPub);
    if (!timingSafeEqual(digest.subarray(0, 16), fields.hostIdHash)) {
      return { kind: "invalid", reason: "host_hash" };
    }

    const proverHostId = base32(digest.subarray(0, 16));
    if (role === "host" && proverHostId !== target) return { kind: "invalid", reason: "target_mismatch" };

    const { message } = proofMessage({ pass, signPub, relayOrigin, role, target, ts, nonce });
    let sigValid = false;
    try {
      sigValid = ed25519.verify(signature, message, signPub);
    } catch {
      sigValid = false;
    }
    if (!sigValid) return { kind: "invalid", reason: "bad_signature" };

    const replayKey = `${target}|${ts}|${toBase64Url(nonce)}`;
    this.#pruneReplay(nowMs);
    if (this.#replay.has(replayKey)) return { kind: "invalid", reason: "replay" };
    this.#replay.set(replayKey, nowMs);

    return { kind: "valid", proverHostId };
  }

  #pruneReplay(nowMs: number): void {
    const cutoff = nowMs - this.#policy.replayWindowSeconds * 1000;
    for (const [key, seenAt] of this.#replay) {
      if (seenAt < cutoff) this.#replay.delete(key);
    }
  }

  #loadOrCreateKey(sql: SqlPort): { readonly activeKid: number; readonly keys: Map<number, Uint8Array> } {
    sql.exec(
      "CREATE TABLE IF NOT EXISTS pass_keys (kid INTEGER PRIMARY KEY, secret TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 0)",
    );
    const rows = sql.exec("SELECT kid, secret, active FROM pass_keys ORDER BY kid ASC");
    const keys = new Map<number, Uint8Array>();
    let activeKid = 0;
    for (const row of rows) {
      const kid = typeof row["kid"] === "number" ? row["kid"] : undefined;
      const secretText = typeof row["secret"] === "string" ? row["secret"] : undefined;
      const secret = secretText === undefined ? undefined : fromBase64Url(secretText);
      if (kid === undefined || secret === undefined) continue;
      keys.set(kid, secret);
      if (row["active"] === 1) activeKid = kid;
    }
    if (keys.size === 0) {
      const generated = crypto.getRandomValues(new Uint8Array(32));
      sql.exec("INSERT INTO pass_keys (kid, secret, active) VALUES (?, ?, 1)", 1, toBase64Url(generated));
      keys.set(1, generated);
      return { activeKid: 1, keys };
    }
    if (!keys.has(activeKid)) activeKid = Math.max(...keys.keys());
    return { activeKid, keys };
  }
}
