import { timingSafeEqual } from "node:crypto";
import { resolve, sep } from "node:path";

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

export function textResponse(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(`${body}\n`, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

export function methodNotAllowed(allow: string): Response {
  return new Response(null, {
    status: 405,
    headers: {
      Allow: allow,
      "Cache-Control": "no-store",
    },
  });
}

export function constantTimeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  if (left.byteLength !== right.byteLength) return false;
  return timingSafeEqual(left, right);
}

export function verifyBearerToken(header: string | null, expectedToken: string | undefined): boolean {
  if (expectedToken === undefined || expectedToken === "" || header === null) return false;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (match?.[1] === undefined) return false;
  return constantTimeEqual(match[1], expectedToken);
}

export function hasSuspiciousRawPath(rawUrl: string): boolean {
  const pathPart = rawUrl.split("?")[0]?.split("#")[0] ?? "";
  return /(?:%2e|%2f|%5c|\\|\0)/i.test(pathPart) || pathPart.includes("..");
}

export function safeResolvePath(rootDir: string, ...segments: readonly string[]): string | null {
  const base = resolve(rootDir);
  const target = resolve(base, ...segments);
  if (target === base || !target.startsWith(`${base}${sep}`)) return null;
  return target;
}

export function extractClientIp(request: Request, trustCfIp: boolean): string {
  if (trustCfIp) {
    const cfIp = request.headers.get("CF-Connecting-IP")?.trim();
    if (cfIp !== undefined && cfIp !== "") return cfIp;
  }
  const forwarded = request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim();
  if (forwarded !== undefined && forwarded !== "") return forwarded;
  return "127.0.0.1";
}

export async function readBoundedBytes(request: Request, maxBytes: number): Promise<Uint8Array | "too_large"> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) return "too_large";
  const reader = request.body?.getReader();
  if (reader === undefined) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- stream chunks must be consumed sequentially
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      // oxlint-disable-next-line no-await-in-loop -- cancel once before rejecting oversized payload
      await reader.cancel();
      return "too_large";
    }
    chunks.push(value);
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}
