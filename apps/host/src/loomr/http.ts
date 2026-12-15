import { checkBearer } from "../auth.ts";

export type LoomrHandler = (request: Request) => Promise<Response>;

export function localRequest(request: Request, path: string): Request {
  const headers = new Headers(request.headers);
  for (const name of ["origin", "authorization", "cookie", "proxy-authorization", "connection", "transfer-encoding"]) {
    headers.delete(name);
  }
  headers.set("host", "localhost");
  return new Request(`http://localhost${path}`, {
    method: request.method,
    headers,
    body: request.body,
    signal: request.signal,
  });
}

export const LOOMR_PREFIX = "/v1/loomr";

function allowedOrigin(origin: string | null): origin is string {
  if (origin === "app://-") return true;
  return (
    origin !== null && /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(origin) && URL.canParse(origin)
  );
}

export async function serveOwnerRequest(request: Request, token: string, loomr: LoomrHandler): Promise<Response> {
  const origin = request.headers.get("origin");
  const cors = new Headers({ vary: "Origin" });
  if (allowedOrigin(origin)) {
    cors.set("access-control-allow-origin", origin);
    cors.set("access-control-expose-headers", "etag");
  }
  if (request.method === "OPTIONS") {
    if (!cors.has("access-control-allow-origin")) return new Response(null, { status: 403, headers: cors });
    cors.set("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    cors.set("access-control-allow-headers", "Authorization, Content-Type, If-None-Match");
    return new Response(null, { status: 204, headers: cors });
  }
  if (!checkBearer(request.headers.get("authorization") ?? undefined, token)) {
    return new Response("missing or wrong doriface token", { status: 401, headers: cors });
  }
  const url = new URL(request.url);
  const path = url.pathname.slice(LOOMR_PREFIX.length) || "/";
  const response = await loomr(localRequest(request, path + url.search));
  const headers = new Headers(response.headers);
  for (const [key, value] of cors) headers.append(key, value);
  return new Response(response.body, { status: response.status, headers });
}
