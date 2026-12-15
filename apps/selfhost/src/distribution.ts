import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { parsePointer, type Pointer, type Resolved } from "../../get/src/channel.ts";
import { composeFeed, DESKTOP_FEEDS, FEED_TTL, isDesktopFeed } from "../../get/src/feeds.ts";
import {
  type Channel,
  classify,
  compareVersions,
  CORE_POINTER_KEY,
  coreObjectKey,
  completeKey,
  dlFile,
  githubAssetUrl,
  githubLatestUrl,
  hostManifestKey,
  isChannel,
  isReleaseFile,
  isVersion,
  isVersionFree,
  type Kind,
  objectKey,
  pointerKey,
  type RouteName,
  yankedKey,
} from "../../get/src/names.ts";
import { groupSpans, multipartBody, multipartFraming, type PartGroup } from "../../get/src/multi-range.ts";
import { IMMUTABLE, parseMultiRange, parseRange, resolveRange } from "../../get/src/serve-release.ts";
import type { DayRow, DownloadStats } from "../../get/src/stats.ts";
import { GET_PAGE_CSP, renderGetPage, resolveGetPageLocale } from "./get-page.ts";
import { hasSuspiciousRawPath, methodNotAllowed, safeResolvePath, textResponse } from "./http-utils.ts";

const RELEASE_PATH = /^\/v\/([^/]+)\/([^/]+)$/;
const DESKTOP_PATH = /^\/desktop\/([^/]+)\/(?:([^/]+)\/)?([^/]+)$/;
const HOST_PATH = /^\/host\/([^/]+)\/(?:([^/]+)\/)?([^/]+)$/;
const DL_PATH = /^\/dl\/(?:(beta)\/)?([^/]+)$/;
const INSTALL_PATH = /^\/(?:(beta)\/)?install\.sh$/;
const CORE_PATH = /^\/core\/(?:([^/]+)\/)?([^/]+)$/;
const STATS_CACHE_TTL = "public, max-age=60";

export interface DistributionServiceOptions {
  readonly releasesDir: string;
  readonly downloadsDbPath: string;
  readonly origin: string;
  readonly now?: (() => number) | undefined;
}

export interface DistributionService {
  handleFetch(request: Request): Promise<Response | undefined>;
  serveInstaller(request: Request, channel: Channel, extraHeaders?: Record<string, string>): Promise<Response>;
  readDownloadStats(): DownloadStats;
  close(): void;
}

/** Identifies CLI downloaders vs browsers so `curl | sh` and `probe-web.ts` both work on `/`. */
export function isInstallerClient(request: Request): boolean {
  const ua = request.headers.get("User-Agent") ?? "";
  if (/\b(?:curl|wget)\//i.test(ua)) return true;
  if (ua.includes("Mozilla/")) return false;
  const accept = request.headers.get("Accept") ?? "";
  return !accept.toLowerCase().includes("text/html");
}

function contentTypeForReleaseFile(file: string): string {
  if (/\.(?:txt|sh|sig)$/u.test(file)) return "text/plain; charset=utf-8";
  if (/\.ya?ml$/u.test(file)) return "text/yaml; charset=utf-8";
  if (file.endsWith(".json")) return "application/json";
  return "application/octet-stream";
}

function isCountedRequest(request: Request): boolean {
  if (request.method !== "GET") return false;
  const range = request.headers.get("Range") ?? "";
  if (range !== "" && !range.startsWith("bytes=0-")) return false;
  const ua = request.headers.get("User-Agent") ?? "";
  return !/\bdoriterm-install-qa\b/u.test(ua);
}

interface ReleaseTarget {
  readonly version: string;
  readonly file: string;
  readonly route: RouteName;
  readonly channel: string;
}

function githubRedirect(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: {
      Location: location,
      "Cache-Control": "no-store",
      "X-Doriterm-Source": "github-fallback",
    },
  });
}

function countryOf(request: Request): string {
  const header = request.headers.get("CF-IPCountry")?.trim().toUpperCase() ?? "";
  return /^[A-Z]{2}$/u.test(header) ? header : "XX";
}

function initDownloadsDb(dbPath: string): Database {
  if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath, { create: true });
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS downloads_daily (
      day TEXT NOT NULL,
      kind TEXT NOT NULL,
      route TEXT NOT NULL,
      channel TEXT NOT NULL,
      version TEXT NOT NULL,
      platform TEXT NOT NULL,
      country TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, kind, route, channel, version, platform, country)
    );
    CREATE INDEX IF NOT EXISTS idx_downloads_day ON downloads_daily(day);
  `);
  return db;
}

function manifestVersion(body: string): unknown {
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "version") : undefined;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function acceptsGzip(request: Request): boolean {
  const header = request.headers.get("Accept-Encoding") ?? "";
  return header.split(",").some((part) => {
    const [encoding = "", ...params] = part.trim().toLowerCase().split(";");
    if (encoding.trim() !== "gzip") return false;
    for (const param of params) {
      const [key = "", value = ""] = param.trim().split("=");
      if (key.trim() === "q" && Number(value.trim()) === 0) return false;
    }
    return true;
  });
}

function appendVary(headers: Headers, token: string): void {
  const existing = headers.get("Vary");
  if (existing === null || existing.trim() === "") {
    headers.set("Vary", token);
    return;
  }
  const parts = existing.split(",").map((item) => item.trim().toLowerCase());
  if (!parts.includes(token.toLowerCase())) {
    headers.set("Vary", `${existing}, ${token}`);
  }
}

function serveDiskFile(
  request: Request,
  fullPath: string,
  fileName: string,
  opts: {
    readonly cacheControl: string;
    readonly attachment: boolean;
    readonly extraHeaders?: Record<string, string> | undefined;
  },
): Response {
  if (!existsSync(fullPath)) return textResponse(404, "not found");
  const stat = statSync(fullPath);
  if (!stat.isFile()) return textResponse(404, "not found");

  const gzPath = `${fullPath}.gz`;
  const hasGzipSidecar = !fileName.endsWith(".gz") && existsSync(gzPath) && statSync(gzPath).isFile();
  const rangeHeader = request.headers.get("Range");

  const headers = new Headers({
    "Content-Type": contentTypeForReleaseFile(fileName),
    "Cache-Control": opts.cacheControl,
    "Accept-Ranges": "bytes",
    "X-Doriterm-Source": "local",
    "X-Content-Type-Options": "nosniff",
    ...(opts.attachment ? { "Content-Disposition": `attachment; filename="${fileName}"` } : {}),
    ...opts.extraHeaders,
  });
  if (hasGzipSidecar) appendVary(headers, "Accept-Encoding");

  if (hasGzipSidecar && rangeHeader === null && acceptsGzip(request)) {
    const gzStat = statSync(gzPath);
    headers.set("ETag", `"${gzStat.size.toString(16)}-${Math.trunc(gzStat.mtimeMs).toString(16)}-gz"`);
    headers.set("Content-Encoding", "gzip");
    headers.set("Content-Length", String(gzStat.size));
    if (request.method === "HEAD") return new Response(null, { status: 200, headers });
    return new Response(Bun.file(gzPath), { status: 200, headers });
  }

  const etag = `"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
  headers.set("ETag", etag);

  if (request.method === "HEAD") {
    headers.set("Content-Length", String(stat.size));
    return new Response(null, { status: 200, headers });
  }

  const file = Bun.file(fullPath);
  const ifRange = request.headers.get("If-Range");
  const rangeAllowed = ifRange === null || ifRange === etag;
  const range = rangeAllowed ? parseRange(rangeHeader) : null;
  if (range !== null) {
    const span = resolveRange(range, stat.size);
    if (span === null) {
      return textResponse(416, "range not satisfiable", { "Content-Range": `bytes */${stat.size}` });
    }
    headers.set("Content-Length", String(span.length));
    headers.set("Content-Range", `bytes ${span.offset}-${span.offset + span.length - 1}/${stat.size}`);
    return new Response(file.slice(span.offset, span.offset + span.length), { status: 206, headers });
  }
  const spans = rangeAllowed ? parseMultiRange(rangeHeader, stat.size) : null;
  if (spans !== null) {
    const groups = groupSpans(spans);
    const boundary = crypto.randomUUID().replaceAll("-", "");
    const framing = multipartFraming(spans, stat.size, headers.get("Content-Type") ?? "", boundary);
    const read = async (group: PartGroup): Promise<ReadableStream<Uint8Array>> =>
      file.slice(group.offset, group.offset + group.length).stream();
    headers.set("Content-Type", `multipart/byteranges; boundary=${boundary}`);
    headers.set("Content-Length", String(framing.length));
    return new Response(multipartBody(groups, read, framing), { status: 206, headers });
  }

  headers.set("Content-Length", String(stat.size));
  return new Response(file, { status: 200, headers });
}

export function createDistributionService(options: DistributionServiceOptions): DistributionService {
  const now = options.now ?? Date.now;
  const publicOrigin = options.origin.replace(/\/+$/, "");
  const db = initDownloadsDb(options.downloadsDbPath);

  const upsertCount = db.query<void, [string, string, string, string, string, string, string]>(
    `INSERT INTO downloads_daily (day, kind, route, channel, version, platform, country, count)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT (day, kind, route, channel, version, platform, country)
     DO UPDATE SET count = count + 1`,
  );

  function recordCount(event: {
    readonly request: Request;
    readonly kind: Kind;
    readonly route: RouteName;
    readonly channel: string;
    readonly version: string;
    readonly platform: string;
  }): void {
    if (!isCountedRequest(event.request)) return;
    const day = new Date(now()).toISOString().slice(0, 10);
    upsertCount.run(
      day,
      event.kind,
      event.route,
      event.channel,
      event.version,
      event.platform,
      countryOf(event.request),
    );
  }

  function resolveKeyPath(key: string): string | null {
    return safeResolvePath(options.releasesDir, ...key.split("/"));
  }

  function readTextKey(key: string): string | null {
    const fullPath = resolveKeyPath(key);
    if (fullPath === null || !existsSync(fullPath)) return null;
    const stat = statSync(fullPath);
    if (!stat.isFile()) return null;
    return readFileSync(fullPath, "utf8");
  }

  function keyExists(key: string): boolean {
    const fullPath = resolveKeyPath(key);
    if (fullPath === null || !existsSync(fullPath)) return false;
    return statSync(fullPath).isFile();
  }

  function readPointer(channel: Channel): Pointer | null {
    const raw = readTextKey(pointerKey(channel));
    return raw === null ? null : parsePointer(raw);
  }

  function offeredForChannel(channel: Channel): Resolved | null {
    const pointer = readPointer(channel);
    if (pointer === null) return null;
    if (!keyExists(yankedKey(pointer.version))) {
      return {
        channel,
        version: pointer.version,
        rollout: pointer.rollout,
        ...(pointer.minimum === undefined ? {} : { minimum: pointer.minimum }),
      };
    }
    const { previous, minimum } = pointer;
    if (previous === undefined || keyExists(yankedKey(previous))) return null;
    const floor = minimum !== undefined && compareVersions(minimum, previous) <= 0 ? { minimum } : {};
    return { channel, version: previous, rollout: 100, ...floor };
  }

  function resolveChannel(channel: Channel): Resolved | null {
    const stable = offeredForChannel("stable");
    if (channel === "stable") return stable;
    const beta = offeredForChannel("beta");
    if (beta === null || stable === null) return beta ?? stable;
    return compareVersions(beta.version, stable.version) >= 0 ? beta : stable;
  }

  function redirectDesktopAsset(request: Request, target: ReleaseTarget): Response | null {
    const { version, file, route, channel } = target;
    if (route === "host-update" || isDesktopFeed(file)) return null;
    const asset = classify(version, file);
    if (asset?.kind !== "desktop") return null;
    if (asset.counted) recordCount({ request, kind: asset.kind, route, channel, version, platform: asset.platform });
    return githubRedirect(githubAssetUrl(version, file));
  }

  function serveReleaseFile(request: Request, target: ReleaseTarget): Response {
    if (!isVersion(target.version) || !isReleaseFile(target.file) || target.file.endsWith(".gz")) {
      return textResponse(404, "unknown release file");
    }
    if (!keyExists(completeKey(target.version))) {
      return textResponse(404, "release not published");
    }
    const fullPath = resolveKeyPath(objectKey(target.version, target.file));
    if (fullPath === null || !existsSync(fullPath)) {
      return redirectDesktopAsset(request, target) ?? textResponse(404, "release file not found");
    }
    const cacheControl = target.file.endsWith(".sig") ? FEED_TTL : IMMUTABLE;
    const response = serveDiskFile(request, fullPath, target.file, { cacheControl, attachment: true });
    if (response.status < 300) {
      const asset = classify(target.version, target.file);
      if (asset !== null && asset.counted) {
        recordCount({
          request,
          kind: asset.kind,
          route: target.route,
          channel: target.channel,
          version: target.version,
          platform: asset.platform,
        });
      }
    }
    return response;
  }

  async function serveInstaller(
    request: Request,
    channel: Channel,
    extraHeaders?: Record<string, string>,
  ): Promise<Response> {
    const resolved = resolveChannel(channel);
    if (resolved !== null) {
      const fullPath = resolveKeyPath(objectKey(resolved.version, "install.sh"));
      if (fullPath !== null && existsSync(fullPath)) {
        const response = serveDiskFile(request, fullPath, "install.sh", {
          cacheControl: "no-cache",
          attachment: false,
          extraHeaders,
        });
        if (response.status < 300) {
          recordCount({
            request,
            kind: "installer",
            route: "dl",
            channel,
            version: resolved.version,
            platform: "",
          });
        }
        return response;
      }
    }
    if (channel === "stable") {
      const fallbackPath = safeResolvePath(options.releasesDir, "install.sh");
      if (fallbackPath !== null && existsSync(fallbackPath)) {
        const response = serveDiskFile(request, fallbackPath, "install.sh", {
          cacheControl: "no-cache",
          attachment: false,
          extraHeaders,
        });
        if (response.status < 300) {
          recordCount({
            request,
            kind: "installer",
            route: "dl",
            channel: "stable",
            version: "0.0.0",
            platform: "",
          });
        }
        return response;
      }
    }
    return textResponse(404, `no installer published for ${channel}`, extraHeaders);
  }

  function serveDl(request: Request, channel: Channel, key: string): Response {
    if (dlFile(key, "0.0.0") === null) return textResponse(404, "unknown download");
    const resolved = resolveChannel(channel);
    if (resolved === null) {
      if (readPointer(channel) !== null) return textResponse(503, `every ${channel} version is yanked`);
      return githubRedirect(githubLatestUrl(isVersionFree(key) ? dlFile(key, "0.0.0") : null));
    }
    const file = dlFile(key, resolved.version) ?? key;
    const hasLocal = keyExists(completeKey(resolved.version)) && keyExists(objectKey(resolved.version, file));
    if (!hasLocal) {
      return (
        redirectDesktopAsset(request, { version: resolved.version, file, route: "dl", channel }) ??
        githubRedirect(githubAssetUrl(resolved.version, file))
      );
    }
    return new Response(null, {
      status: 302,
      headers: {
        Location: `${publicOrigin}/v/${resolved.version}/${file}?via=dl&channel=${channel}`,
        "Cache-Control": "no-store",
        "X-Doriterm-Source": "local",
      },
    });
  }

  function fallbackPrevious(channel: Channel, currentVersion: string): Resolved | null {
    const pointer = readPointer(channel);
    const previous = pointer?.previous;
    if (pointer === null || previous === undefined || previous === currentVersion || keyExists(yankedKey(previous))) {
      return null;
    }
    const floor =
      pointer.minimum !== undefined && compareVersions(pointer.minimum, previous) <= 0
        ? { minimum: pointer.minimum }
        : {};
    return { channel, version: previous, rollout: 100, ...floor };
  }

  function serveDesktopFeed(request: Request, channel: Channel, feed: string): Response {
    const resolved = resolveChannel(channel);
    if (resolved === null) return textResponse(404, `the ${channel} channel has no release yet`);
    let active = resolved;
    let stored = readTextKey(objectKey(active.version, feed));
    if (stored === null) {
      const previous = fallbackPrevious(resolved.channel, resolved.version);
      const previousFeed = previous === null ? null : readTextKey(objectKey(previous.version, feed));
      if (previous !== null && previousFeed !== null) {
        active = previous;
        stored = previousFeed;
      }
    }
    if (stored === null) return textResponse(404, `${resolved.version} has no ${feed}`);
    const body = composeFeed(stored, active);
    if (body === null) return textResponse(502, `${active.version}'s ${feed} does not describe that release`);
    recordCount({
      request,
      kind: "check",
      route: "desktop-update",
      channel,
      version: active.version,
      platform: DESKTOP_FEEDS[feed] ?? "",
    });
    return new Response(request.method === "HEAD" ? null : body, {
      status: 200,
      headers: {
        "Content-Type": "text/yaml; charset=utf-8",
        "Cache-Control": FEED_TTL,
        "X-Doriterm-Source": "local",
      },
    });
  }

  function serveHostManifest(request: Request, channel: Channel, signature: boolean): Response {
    const resolved = resolveChannel(channel);
    if (resolved === null) return textResponse(404, `the ${channel} channel has no release yet`);
    const key = hostManifestKey(resolved.channel);
    const body = readTextKey(key);
    const sig = readTextKey(`${key}.sig`);
    if (body === null || sig === null) return textResponse(404, `the ${channel} channel has no host manifest yet`);
    if (manifestVersion(body) !== resolved.version) {
      return textResponse(503, "the host manifest is being updated");
    }
    if (!signature) {
      recordCount({
        request,
        kind: "check",
        route: "host-update",
        channel,
        version: resolved.version,
        platform: "",
      });
    }
    return new Response(request.method === "HEAD" ? null : signature ? sig : body, {
      status: 200,
      headers: {
        "Content-Type": signature ? "text/plain; charset=utf-8" : "application/json",
        "Cache-Control": FEED_TTL,
        "X-Doriterm-Source": "local",
      },
    });
  }

  function serveCore(request: Request, version: string | undefined, file: string): Response {
    if (version !== undefined) {
      if (!isVersion(version) || !isReleaseFile(file)) return textResponse(404, "not a herdr-core file");
      const fullPath = resolveKeyPath(coreObjectKey(version, file));
      if (fullPath === null || !existsSync(fullPath)) return textResponse(404, "herdr-core has no such mirrored file");
      return serveDiskFile(request, fullPath, file, {
        cacheControl: file.endsWith(".sig") ? FEED_TTL : IMMUTABLE,
        attachment: !file.endsWith(".json") && !file.endsWith(".sig"),
      });
    }
    if (file !== "latest.json") return textResponse(404, "not a herdr-core file");
    const pointerText = readTextKey(CORE_POINTER_KEY) ?? readTextKey("core/latest.json");
    if (pointerText === null) return textResponse(404, "no herdr-core release is mirrored yet");
    let named: unknown;
    try {
      named = JSON.parse(pointerText);
    } catch {
      return textResponse(503, "core/latest is malformed");
    }
    const latest = typeof named === "object" && named !== null ? Reflect.get(named, "version") : undefined;
    if (typeof latest !== "string" || !isVersion(latest)) return textResponse(503, "core/latest names no version");
    const manifestPath = resolveKeyPath(coreObjectKey(latest, "manifest.json"));
    if (manifestPath === null || !existsSync(manifestPath)) {
      return textResponse(404, "mirrored herdr-core manifest missing");
    }
    return serveDiskFile(request, manifestPath, "manifest.json", {
      cacheControl: FEED_TTL,
      attachment: false,
    });
  }

  function readDownloadStats(): DownloadStats {
    const kindRows = db
      .query<{ kind: string; total: number }, []>("SELECT kind, SUM(count) AS total FROM downloads_daily GROUP BY kind")
      .all();
    const byKindAll: Record<string, number> = {};
    for (const row of kindRows) byKindAll[row.kind] = row.total;
    const { check = 0, ...downloadKinds } = byKindAll;

    const cutoff = new Date(now() - 29 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const dayRows = db
      .query<DayRow, [string]>(
        `SELECT day, kind, route, channel, version, platform, SUM(count) AS count
         FROM downloads_daily
         WHERE day >= ?
         GROUP BY day, kind, route, channel, version, platform
         ORDER BY day, kind, route, channel, version, platform`,
      )
      .all(cutoff);
    const latestRow = db.query<{ day: string | null }, []>("SELECT MAX(day) AS day FROM downloads_daily").get();

    return {
      downloads: Object.values(downloadKinds).reduce((sum, count) => sum + count, 0),
      byKind: downloadKinds,
      checks: check,
      rolledUpThrough: latestRow?.day ?? null,
      last30Days: dayRows,
    };
  }

  function serveStats(request: Request): Response {
    const body = JSON.stringify(readDownloadStats());
    return new Response(request.method === "HEAD" ? null : body, {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": STATS_CACHE_TTL,
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  function listAvailableReleaseFiles(version: string | null): ReadonlySet<string> {
    if (version === null || !keyExists(completeKey(version))) return new Set();
    const versionDir = resolveKeyPath(`releases/v${version}`);
    if (versionDir === null || !existsSync(versionDir)) return new Set();
    const files = new Set<string>();
    for (const name of readdirSync(versionDir)) {
      if (name.endsWith(".gz")) continue;
      const fullPath = join(versionDir, name);
      if (existsSync(fullPath) && statSync(fullPath).isFile()) files.add(name);
    }
    return files;
  }

  function serveGetPage(request: Request): Response {
    const version = resolveChannel("stable")?.version ?? null;
    const availableFiles = listAvailableReleaseFiles(version);
    const locale = resolveGetPageLocale(request);
    const html = renderGetPage(options.origin, version, availableFiles, locale);
    return new Response(request.method === "HEAD" ? null : html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
        "CDN-Cache-Control": "no-store",
        Vary: "Accept-Language",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": GET_PAGE_CSP,
      },
    });
  }

  return {
    async handleFetch(request: Request): Promise<Response | undefined> {
      const url = new URL(request.url);
      const { pathname } = url;
      const isDistributionPrefix =
        pathname === "/get" ||
        pathname === "/get/" ||
        pathname === "/install.sh" ||
        pathname === "/beta/install.sh" ||
        pathname === "/stats/downloads" ||
        pathname.startsWith("/dl/") ||
        pathname.startsWith("/v/") ||
        pathname.startsWith("/desktop/") ||
        pathname.startsWith("/host/") ||
        pathname.startsWith("/core/");
      if (!isDistributionPrefix) return undefined;
      if (hasSuspiciousRawPath(request.url)) return textResponse(404, "invalid path");
      if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET, HEAD");

      if (pathname === "/get" || pathname === "/get/") return serveGetPage(request);
      if (pathname === "/stats/downloads") return serveStats(request);

      const install = INSTALL_PATH.exec(pathname);
      if (install !== null) return serveInstaller(request, install[1] === "beta" ? "beta" : "stable");

      const dl = DL_PATH.exec(pathname);
      if (dl?.[2] !== undefined) return serveDl(request, dl[1] === "beta" ? "beta" : "stable", dl[2]);

      const release = RELEASE_PATH.exec(pathname);
      if (release?.[1] !== undefined && release[2] !== undefined) {
        const via = url.searchParams.get("via") === "dl";
        const channel = url.searchParams.get("channel") ?? "";
        return serveReleaseFile(request, {
          version: release[1],
          file: release[2],
          route: via ? "dl" : "v",
          channel: via && isChannel(channel) ? channel : "",
        });
      }

      const desktop = DESKTOP_PATH.exec(pathname);
      if (desktop?.[1] !== undefined && desktop[3] !== undefined) {
        const [, channel, version, file] = desktop;
        if (!isChannel(channel)) return textResponse(404, "unknown channel");
        if (version !== undefined) {
          return serveReleaseFile(request, { version, file, route: "desktop-update", channel });
        }
        return isDesktopFeed(file) ? serveDesktopFeed(request, channel, file) : textResponse(404, "unknown feed");
      }

      const host = HOST_PATH.exec(pathname);
      if (host?.[1] !== undefined && host[3] !== undefined) {
        const [, channel, version, file] = host;
        if (!isChannel(channel)) return textResponse(404, "unknown channel");
        if (version !== undefined) {
          return serveReleaseFile(request, { version, file, route: "host-update", channel });
        }
        if (file === "manifest.json" || file === "manifest.json.sig") {
          return serveHostManifest(request, channel, file.endsWith(".sig"));
        }
        return textResponse(404, "unknown host file");
      }

      const core = CORE_PATH.exec(pathname);
      if (core?.[2] !== undefined) return serveCore(request, core[1], core[2]);

      return textResponse(404, "not found");
    },
    serveInstaller,
    readDownloadStats,
    close(): void {
      db.close();
    },
  };
}
