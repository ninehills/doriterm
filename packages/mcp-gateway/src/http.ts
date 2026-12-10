const CORS_METHODS = "GET, POST, DELETE, OPTIONS";
const CORS_HEADERS = "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID";
const CORS_EXPOSE = "Mcp-Session-Id, MCP-Protocol-Version, WWW-Authenticate";

export const CORS_PUBLIC_HEADERS: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": CORS_METHODS,
  "Access-Control-Allow-Headers": CORS_HEADERS,
  "Access-Control-Expose-Headers": CORS_EXPOSE,
  "Access-Control-Max-Age": "86400",
};

export function corsPreflightResponse(extra?: Readonly<Record<string, string>>): Response {
  return new Response(null, {
    status: 204,
    headers: { ...CORS_PUBLIC_HEADERS, ...extra },
  });
}

export function jsonResponse(body: unknown, status = 200, extraHeaders?: Readonly<Record<string, string>>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      Pragma: "no-cache",
      ...extraHeaders,
    },
  });
}

export function oauthErrorResponse(
  error: string,
  description: string,
  status = 400,
  extraHeaders?: Readonly<Record<string, string>>,
): Response {
  return jsonResponse({ error, error_description: description }, status, {
    ...CORS_PUBLIC_HEADERS,
    ...extraHeaders,
  });
}

export function methodNotAllowed(allow: string, extraHeaders?: Readonly<Record<string, string>>): Response {
  return jsonResponse({ error: "method_not_allowed" }, 405, {
    Allow: allow,
    ...extraHeaders,
  });
}

export function wwwAuthenticateHeader(origin: string, extra?: string): string {
  const base = `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`;
  return extra === undefined ? base : `${base}, ${extra}`;
}

export function unauthorizedMcpResponse(origin: string, description = "missing or invalid access token"): Response {
  return jsonResponse({ error: "invalid_token", error_description: description }, 401, {
    ...CORS_PUBLIC_HEADERS,
    "WWW-Authenticate": wwwAuthenticateHeader(origin),
  });
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function readBoundedText(request: Request, maxBytes: number): Promise<string | "too_large"> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) return "too_large";
  }
  const reader = request.body?.getReader();
  if (reader === undefined) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  const drain = async (): Promise<string | "too_large"> => {
    const { done, value } = await reader.read();
    if (done) {
      const joined = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        joined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return new TextDecoder().decode(joined);
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return "too_large";
    }
    chunks.push(value);
    return drain();
  };
  return drain();
}

export async function readJsonBody(
  request: Request,
  maxBytes: number,
): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly response: Response }> {
  const text = await readBoundedText(request, maxBytes);
  if (text === "too_large") {
    return { ok: false, response: jsonResponse({ error: "payload_too_large" }, 413) };
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, response: jsonResponse({ error: "invalid_request", error_description: "invalid JSON" }, 400) };
  }
}

export function checkSameOrigin(request: Request, configuredOrigin: string): Response | undefined {
  const secFetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (secFetchSite !== undefined && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return jsonResponse({ error: "forbidden", error_description: "cross-origin request refused" }, 403);
  }
  const origin = request.headers.get("origin");
  if (origin === null || origin === "") return undefined;
  const requestOrigin = new URL(request.url).origin;
  if (origin !== configuredOrigin && origin !== requestOrigin) {
    return jsonResponse({ error: "forbidden", error_description: "origin mismatch" }, 403);
  }
  return undefined;
}
