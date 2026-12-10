import { base64urlDecode, base64urlEncode, bytesEqual, concatBytes } from "@doriface/crypto";
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";

const KEY_WRAP_INFO = new TextEncoder().encode("doriface-mcp-key-wrap-v1");
const ENVELOPE_VERSION = 1;
const NONCE_BYTES = 12;
const KEY_BYTES = 32;
const TOKEN_SECRET_BYTES = 32;
const TOKEN_ID_BYTES = 16;

export const ACCESS_TOKEN_PREFIX = "dori_at_";
export const REFRESH_TOKEN_PREFIX = "dori_rt_";

export interface WrappedKeyMaterial {
  readonly signPriv: Uint8Array;
  readonly noisePriv: Uint8Array;
}

export interface ParsedToken {
  readonly kind: "access" | "refresh";
  readonly id: string;
  readonly secret: string;
  readonly secretBytes: Uint8Array;
}

export interface MintedToken {
  readonly id: string;
  readonly token: string;
  readonly tokenHash: string;
  readonly secretBytes: Uint8Array;
}

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

export function sha256Hex(value: string): string {
  const digest = sha256(utf8(value));
  let out = "";
  for (const byte of digest) out += byte.toString(16).padStart(2, "0");
  return out;
}

export function randomId(bytes = TOKEN_ID_BYTES): string {
  return base64urlEncode(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function mintToken(kind: "access" | "refresh"): MintedToken {
  const id = randomId(TOKEN_ID_BYTES);
  const secretBytes = crypto.getRandomValues(new Uint8Array(TOKEN_SECRET_BYTES));
  const secret = base64urlEncode(secretBytes);
  const prefix = kind === "access" ? ACCESS_TOKEN_PREFIX : REFRESH_TOKEN_PREFIX;
  const token = `${prefix}${id}.${secret}`;
  return { id, token, tokenHash: sha256Hex(token), secretBytes };
}

export function parseToken(raw: string, expectedKind: "access" | "refresh"): ParsedToken | undefined {
  const prefix = expectedKind === "access" ? ACCESS_TOKEN_PREFIX : REFRESH_TOKEN_PREFIX;
  if (!raw.startsWith(prefix)) return undefined;
  const rest = raw.slice(prefix.length);
  const dot = rest.indexOf(".");
  if (dot <= 0 || dot !== rest.lastIndexOf(".")) return undefined;
  const id = rest.slice(0, dot);
  const secret = rest.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]{16,64}$/u.test(id) || !/^[A-Za-z0-9_-]{43}$/u.test(secret)) return undefined;
  let secretBytes: Uint8Array;
  try {
    secretBytes = base64urlDecode(secret);
  } catch {
    return undefined;
  }
  if (secretBytes.byteLength !== TOKEN_SECRET_BYTES) return undefined;
  return { kind: expectedKind, id, secret, secretBytes };
}

function deriveWrapKey(secretBytes: Uint8Array, grantId: string): Uint8Array {
  return hkdf(sha256, secretBytes, utf8(grantId), KEY_WRAP_INFO, KEY_BYTES);
}

export function wrapDeviceKeys(material: WrappedKeyMaterial, secretBytes: Uint8Array, grantId: string): string {
  if (material.signPriv.byteLength !== KEY_BYTES || material.noisePriv.byteLength !== KEY_BYTES) {
    throw new Error("device private keys must be 32 bytes each");
  }
  const wrapKey = deriveWrapKey(secretBytes, grantId);
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const aad = utf8(grantId);
  const plaintext = concatBytes(material.signPriv, material.noisePriv);
  const ciphertext = chacha20poly1305(wrapKey, nonce, aad).encrypt(plaintext);
  plaintext.fill(0);
  wrapKey.fill(0);
  const payload = new Uint8Array(1 + NONCE_BYTES + ciphertext.byteLength);
  payload[0] = ENVELOPE_VERSION;
  payload.set(nonce, 1);
  payload.set(ciphertext, 1 + NONCE_BYTES);
  return base64urlEncode(payload);
}

export function unwrapDeviceKeys(
  envelope: string,
  secretBytes: Uint8Array,
  grantId: string,
): WrappedKeyMaterial | undefined {
  if (envelope === "") return undefined;
  let payload: Uint8Array;
  try {
    payload = base64urlDecode(envelope);
  } catch {
    return undefined;
  }
  if (payload.byteLength < 1 + NONCE_BYTES + KEY_BYTES * 2 + 16 || payload[0] !== ENVELOPE_VERSION) {
    return undefined;
  }
  const nonce = payload.subarray(1, 1 + NONCE_BYTES);
  const ciphertext = payload.subarray(1 + NONCE_BYTES);
  const wrapKey = deriveWrapKey(secretBytes, grantId);
  try {
    const plaintext = chacha20poly1305(wrapKey, nonce, utf8(grantId)).decrypt(ciphertext);
    if (plaintext.byteLength !== KEY_BYTES * 2) return undefined;
    return {
      signPriv: plaintext.slice(0, KEY_BYTES),
      noisePriv: plaintext.slice(KEY_BYTES, KEY_BYTES * 2),
    };
  } catch {
    return undefined;
  } finally {
    wrapKey.fill(0);
  }
}

export function verifyPkceS256(codeVerifier: string, expectedChallenge: string): boolean {
  if (codeVerifier.length < 43 || codeVerifier.length > 128) return false;
  if (!/^[A-Za-z0-9._~-]+$/u.test(codeVerifier)) return false;
  const computed = base64urlEncode(sha256(utf8(codeVerifier)));
  return bytesEqual(utf8(computed), utf8(expectedChallenge));
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  return bytesEqual(utf8(a), utf8(b));
}
