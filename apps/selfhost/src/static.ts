import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { hasSuspiciousRawPath, methodNotAllowed, safeResolvePath, textResponse } from "./http-utils.ts";

export const STORAGE_MARK_PATH = "/storage-mark";
export const STORAGE_MARK_COOKIE = "doriterm-paired";
const MARK_ATTRIBUTES = `Path=${STORAGE_MARK_PATH}; Secure; HttpOnly; SameSite=Strict`;
const MARK_MAX_AGE = 400 * 24 * 60 * 60;
const LEGACY_MARK = "1";

const CONTAINERS = ["app", "tab"] as const;
type Container = (typeof CONTAINERS)[number];
const KEEPING = ["kept", "best-effort", "unsupported", "unknown"] as const;
type MarkKeeping = (typeof KEEPING)[number];

interface Mark {
  readonly container: Container;
  readonly kept: MarkKeeping;
}

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

const ASSET_EXTENSION = /\.[a-z0-9]{1,12}$/i;

const PUBLIC_ICON_PATHS = new Set([
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/favicon.svg",
  "/favicon-16.png",
  "/favicon-32.png",
  "/apple-touch-icon.png",
  "/og.png",
  "/favicon.ico",
]);

function isPublicIconPath(pathname: string): boolean {
  return PUBLIC_ICON_PATHS.has(pathname) || /^\/icon-maskable-[a-z0-9-]+\.png$/i.test(pathname);
}

function isOAuthAuthorizePath(pathname: string): boolean {
  return pathname === "/oauth/authorize" || pathname === "/oauth/authorize/";
}

export interface StaticHandlerOptions {
  readonly webDir: string;
  readonly landingDir: string;
  readonly origin: string;
}

export interface StaticHandler {
  handleStorageMark(request: Request): Promise<Response>;
  handleLanding(request: Request): Response | undefined;
  handleWeb(request: Request, extraHeaders?: Record<string, string>): Response;
}

function oneOf<T extends string>(choices: readonly T[], value: unknown): T | undefined {
  return choices.find((choice) => choice === value);
}

function parseMark(container: unknown, kept: unknown): Mark | undefined {
  const c = oneOf(CONTAINERS, container);
  const k = oneOf(KEEPING, kept);
  return c === undefined || k === undefined ? undefined : { container: c, kept: k };
}

function readCookie(header: string | null): { readonly paired: boolean; readonly mark: Mark | null } {
  const prefix = `${STORAGE_MARK_COOKIE}=`;
  const value = (header ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
  if (value === LEGACY_MARK) return { paired: true, mark: null };
  const [container, kept, ...rest] = (value ?? "").split(".");
  const mark = rest.length === 0 ? parseMark(container, kept) : undefined;
  return mark === undefined ? { paired: false, mark: null } : { paired: true, mark };
}

async function readMarkBody(request: Request): Promise<string | undefined> {
  const text = await request.text().catch(() => undefined);
  if (text === "") return LEGACY_MARK;
  let body: unknown;
  try {
    body = JSON.parse(text ?? "");
  } catch {
    return undefined;
  }
  if (typeof body !== "object" || body === null) return undefined;
  const mark = parseMark(Reflect.get(body, "container"), Reflect.get(body, "kept"));
  return mark === undefined ? undefined : `${mark.container}.${mark.kept}`;
}

function isSameOriginMutation(request: Request, configuredOrigin: string): boolean {
  const origin = request.headers.get("Origin");
  if (origin === null) return false;
  const url = new URL(request.url);
  if (origin === url.origin) return true;
  if (configuredOrigin !== "" && origin === configuredOrigin) return true;
  const forwardedProto = request.headers.get("X-Forwarded-Proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwardedProto === "https" && origin === `https://${url.host}`) return true;
  return false;
}

function defaultCsp(origin: string): string {
  const wsOrigin = origin.replace(/^http/i, "ws");
  return [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'sha256-kLmvWqfziFavKtqHqRsb90f006UAK2Dmd0It5Iz2KFA='",
    "img-src 'self' blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${origin} ${wsOrigin} wss://*.soniox.com`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join("; ");
}

function parseCspFromHeadersFile(content: string): string | undefined {
  return /^\/\*\n(?:  .*\n)*?  Content-Security-Policy: (.+)$/m.exec(content)?.[1]?.trim();
}

function mimeTypeFor(filePath: string): string {
  return MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

function webCacheControl(pathname: string): string {
  if (pathname.startsWith("/assets/") || pathname.startsWith("/code-chunks/")) {
    return "public, max-age=31536000, immutable";
  }
  if (pathname === "/sw.js" || pathname === "/manifest.webmanifest" || pathname === "/build.json") {
    return "no-store, no-cache, must-revalidate";
  }
  return "public, max-age=0, must-revalidate, no-transform";
}

function serveExistingFile(request: Request, fullPath: string, headers: Headers): Response {
  const stat = statSync(fullPath);
  headers.set("Content-Length", String(stat.size));
  return new Response(request.method === "HEAD" ? null : Bun.file(fullPath), { status: 200, headers });
}

function resolveRegularFile(rootDir: string, relativePath: string): string | null {
  const stripped = relativePath.replace(/^\/+/, "");
  if (stripped === "" || stripped === "_headers" || stripped.endsWith("/_headers")) return null;
  const fullPath = safeResolvePath(rootDir, stripped);
  if (fullPath === null || !existsSync(fullPath)) return null;
  const stat = statSync(fullPath);
  if (stat.isFile()) return fullPath;
  if (stat.isDirectory()) {
    const indexFile = safeResolvePath(rootDir, stripped, "index.html");
    if (indexFile !== null && existsSync(indexFile) && statSync(indexFile).isFile()) return indexFile;
  }
  return null;
}

export function createStaticHandler(options: StaticHandlerOptions): StaticHandler {
  const fallbackPolicy = defaultCsp(options.origin);
  let cachedPolicy: { mtimeMs: number; value: string } | undefined;

  function resolveCsp(): string {
    const headersPath = join(options.webDir, "_headers");
    if (!existsSync(headersPath)) return fallbackPolicy;
    const stat = statSync(headersPath);
    if (!stat.isFile()) return fallbackPolicy;
    if (cachedPolicy !== undefined && cachedPolicy.mtimeMs === stat.mtimeMs) return cachedPolicy.value;
    const parsed = parseCspFromHeadersFile(readFileSync(headersPath, "utf8")) ?? fallbackPolicy;
    cachedPolicy = { mtimeMs: stat.mtimeMs, value: parsed };
    return parsed;
  }

  function webHeaders(pathname: string, filePath: string, extraHeaders?: Record<string, string>): Headers {
    const publicIcon = isPublicIconPath(pathname);
    const headers = new Headers({
      "Content-Type": mimeTypeFor(filePath),
      "Cache-Control": webCacheControl(pathname),
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": resolveCsp(),
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": publicIcon ? "cross-origin" : "same-origin",
      ...(publicIcon ? { "Access-Control-Allow-Origin": "*" } : {}),
      ...extraHeaders,
    });
    if (pathname === "/sw.js" || pathname === "/manifest.webmanifest" || pathname === "/build.json") {
      headers.set("CDN-Cache-Control", "no-store");
    }
    if (pathname === "/manifest.webmanifest") {
      headers.set("Content-Type", "application/manifest+json");
    }
    return headers;
  }

  async function handleStorageMark(request: Request): Promise<Response> {
    const headers = new Headers({ "Cache-Control": "no-store" });
    if ((request.method === "POST" || request.method === "DELETE") && !isSameOriginMutation(request, options.origin)) {
      return new Response(null, { status: 403, headers });
    }
    switch (request.method) {
      case "GET": {
        const { paired, mark } = readCookie(request.headers.get("Cookie"));
        headers.set("Content-Type", "application/json");
        const body = { paired, container: mark?.container ?? null, kept: mark?.kept ?? null };
        return new Response(JSON.stringify(body), { status: 200, headers });
      }
      case "POST": {
        const value = await readMarkBody(request);
        if (value === undefined) return new Response(null, { status: 400, headers });
        headers.set("Set-Cookie", `${STORAGE_MARK_COOKIE}=${value}; Max-Age=${MARK_MAX_AGE}; ${MARK_ATTRIBUTES}`);
        return new Response(null, { status: 204, headers });
      }
      case "DELETE":
        headers.set("Set-Cookie", `${STORAGE_MARK_COOKIE}=; Max-Age=0; ${MARK_ATTRIBUTES}`);
        return new Response(null, { status: 204, headers });
      default:
        return methodNotAllowed("GET, POST, DELETE");
    }
  }

  function handleLanding(request: Request): Response | undefined {
    const { pathname } = new URL(request.url);
    const isLandingRoute =
      pathname === "/privacy" ||
      pathname.startsWith("/privacy/") ||
      pathname === "/telemetry" ||
      pathname.startsWith("/telemetry/") ||
      pathname === "/og.png";
    if (!isLandingRoute) return undefined;
    if (hasSuspiciousRawPath(request.url)) return textResponse(404, "invalid path");
    if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET, HEAD");

    const filePath = resolveRegularFile(options.landingDir, pathname);
    if (filePath === null) return textResponse(404, "not found");

    const publicIcon = isPublicIconPath(pathname);
    const headers = new Headers({
      "Content-Type": mimeTypeFor(filePath),
      "Cache-Control": pathname === "/og.png" ? "public, max-age=86400" : "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      ...(publicIcon
        ? {
            "Cross-Origin-Resource-Policy": "cross-origin",
            "Access-Control-Allow-Origin": "*",
          }
        : {}),
    });
    return serveExistingFile(request, filePath, headers);
  }

  function handleWeb(request: Request, extraHeaders?: Record<string, string>): Response {
    if (hasSuspiciousRawPath(request.url)) return textResponse(404, "invalid path");
    if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET, HEAD");
    const { pathname } = new URL(request.url);
    if (pathname === "/_headers" || pathname.endsWith("/_headers")) return textResponse(404, "not found");
    const mergedHeaders = isOAuthAuthorizePath(pathname)
      ? { "Cross-Origin-Opener-Policy": "unsafe-none", "Cache-Control": "no-store", ...extraHeaders }
      : extraHeaders;

    const webFile = resolveRegularFile(options.webDir, pathname);
    if (webFile !== null) {
      return serveExistingFile(request, webFile, webHeaders(pathname, webFile, mergedHeaders));
    }

    if (pathname === "/favicon.ico") {
      const fallbackFavicon = resolveRegularFile(options.webDir, "/favicon-32.png");
      if (fallbackFavicon !== null) {
        return serveExistingFile(request, fallbackFavicon, webHeaders(pathname, fallbackFavicon, mergedHeaders));
      }
    }

    // Landing pages may reference hashed assets under /assets/*; fall back when absent from webDir.
    if (pathname.startsWith("/assets/")) {
      const landingAsset = resolveRegularFile(options.landingDir, pathname);
      if (landingAsset !== null) {
        return serveExistingFile(request, landingAsset, webHeaders(pathname, landingAsset, mergedHeaders));
      }
      return textResponse(404, "asset not found");
    }

    if (ASSET_EXTENSION.test(pathname)) {
      return textResponse(404, "not found");
    }

    const indexPath = safeResolvePath(options.webDir, "index.html");
    if (indexPath === null || !existsSync(indexPath) || !statSync(indexPath).isFile()) {
      return textResponse(503, "web app bundle not built");
    }
    return serveExistingFile(request, indexPath, webHeaders("/", indexPath, mergedHeaders));
  }

  return {
    handleStorageMark,
    handleLanding,
    handleWeb,
  };
}
