import type { HcConnection } from "@doriface/client";
import { t } from "@doriface/ui";
import type { LoomrRequest, LoomrResponse, LoomrTransport } from "../../../../vendor/loomr/web/dist/embed.js";
import { loopbackOnly } from "../connection/loopback-address.ts";
import { base64Of } from "../terminal/paste-files.ts";

const encode = new TextEncoder();
const decode = new TextDecoder();
const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

function response(status: number, headers: Record<string, string>, bytes: Uint8Array): LoomrResponse {
  return { status, headers, bodyText: async () => decode.decode(bytes), bodyBytes: async () => bytes };
}

function loopbackFetch(url: string, token: string) {
  const base = new URL(loopbackOnly(url, "hc"));
  base.protocol = base.protocol === "ws:" ? "http:" : "https:";
  return ({ method, path, headers, body, signal }: LoomrRequest): Promise<Response> => {
    const target = new URL(`/v1/loomr${path}`, base);
    if (!target.pathname.startsWith("/v1/loomr/api/")) throw new Error(t("Invalid Loomr API path"));
    const auth = new Headers(headers);
    auth.set("Authorization", `Bearer ${token}`);
    return fetch(target, {
      method,
      headers: auth,
      body: body instanceof Uint8Array ? body.slice() : (body ?? null),
      signal: signal ?? null,
      redirect: "error",
    });
  };
}

interface RpcResponse {
  status: number;
  headers: Record<string, string>;
  bodyBase64: string;
}

async function rpc(connection: HcConnection, machine: string | null, req: LoomrRequest): Promise<LoomrResponse> {
  const { method, path, headers, body, signal } = req;
  const bodyBase64 = body == null ? "" : base64Of(typeof body === "string" ? encode.encode(body) : body);
  const input = base64Of(encode.encode(JSON.stringify({ method, path, headers, bodyBase64 })));
  const result = await connection.call(
    "machine.exec",
    { argv: ["doriface-host", "loomr-rpc"], input, ...(machine === null ? {} : { on: machine }) },
    signal === undefined ? {} : { signal },
  );
  if (result.code !== 0 || result.timed_out) {
    const reason = decode.decode(bytesOf(result.stderr)).trim();
    throw new Error(reason || t("Loomr RPC failed (exit code {code})", { code: String(result.code) }));
  }
  if (result.truncated) throw new Error(t("Loomr RPC response was truncated"));
  const reply = JSON.parse(decode.decode(bytesOf(result.stdout))) as RpcResponse;
  return response(reply.status, reply.headers, bytesOf(reply.bodyBase64));
}

export function createLoomrTransport(
  connection: HcConnection,
  machine: string | null,
  loopbackUrl: string | null,
  token: string,
): LoomrTransport {
  const direct = machine === null && loopbackUrl && token ? loopbackFetch(loopbackUrl, token) : null;
  const request = async (req: LoomrRequest): Promise<LoomrResponse> => {
    if (direct === null) return rpc(connection, machine, req);
    const res = await direct(req);
    return response(res.status, Object.fromEntries(res.headers), new Uint8Array(await res.arrayBuffer()));
  };
  const pics = new Map<string, string>();
  const downloads = new AbortController();
  return {
    request,
    stream: (req) => (direct === null ? Promise.resolve(null) : direct(req)),
    async resolvePicUrl(url) {
      if (url.startsWith("blob:")) return url;
      const cached = pics.get(url);
      if (cached !== undefined) return cached;
      const { signal } = downloads;
      const res = await request({ method: "GET", path: url, signal });
      if (res.status !== 200) throw new Error(t("Could not load image (HTTP {status})", { status: res.status }));
      const bytes = await res.bodyBytes();
      signal.throwIfAborted();
      const existing = pics.get(url);
      if (existing !== undefined) return existing;
      const blob = new Blob([bytes.slice()], { type: res.headers["content-type"] ?? "application/octet-stream" });
      const src = URL.createObjectURL(blob);
      pics.set(url, src);
      return src;
    },
    revokeAllPics() {
      downloads.abort();
      for (const src of pics.values()) URL.revokeObjectURL(src);
      pics.clear();
    },
  };
}
