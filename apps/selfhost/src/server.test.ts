import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSelfhostConfig } from "./config.ts";
import type { StandaloneRelay } from "./relay-contract.ts";
import { type RunningSelfhostServer, startSelfhostServer } from "./server.ts";

interface ServerHarness {
  readonly dir: string;
  readonly running: RunningSelfhostServer;
  readonly csp: string;
}

const active: ServerHarness[] = [];

function startHarness(relay?: StandaloneRelay, extraEnv?: Readonly<Record<string, string | undefined>>): ServerHarness {
  const dir = mkdtempSync(join(tmpdir(), "dori-selfhost-server-"));
  const webDir = join(dir, "web");
  const landingDir = join(dir, "landing");
  mkdirSync(join(webDir, "assets"), { recursive: true });
  mkdirSync(join(landingDir, "privacy"), { recursive: true });
  mkdirSync(join(landingDir, "telemetry"), { recursive: true });

  const csp =
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self' https://dori.ninehills.tech wss://dori.ninehills.tech wss://*.soniox.com; frame-ancestors 'none'";
  writeFileSync(join(webDir, "_headers"), `/*\n  Content-Security-Policy: ${csp}\n`);
  writeFileSync(join(webDir, "index.html"), '<!doctype html><script type="module" src="/assets/app.js"></script>');
  writeFileSync(join(webDir, "assets", "app.js"), "console.log('doriterm');");
  writeFileSync(join(webDir, "sw.js"), "// sw precache assets/app.js");
  writeFileSync(join(webDir, "manifest.webmanifest"), JSON.stringify({ scope: "/", start_url: "/" }));
  writeFileSync(join(webDir, "build.json"), JSON.stringify({ version: "0.1.47", sha: "deadbeef" }));
  writeFileSync(join(webDir, "icon-192.png"), new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(webDir, "icon-maskable-192.png"), new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(webDir, "icon.svg"), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  writeFileSync(join(webDir, "favicon-32.png"), new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));

  writeFileSync(join(landingDir, "privacy", "index.html"), "<html><body>Privacy Policy</body></html>");
  writeFileSync(join(landingDir, "telemetry", "index.html"), "<html><body>Telemetry Notice</body></html>");
  writeFileSync(join(landingDir, "og.png"), new Uint8Array([0x89, 0x50, 0x4e, 0x47]));

  const config = parseSelfhostConfig({
    SELFHOST_HOST: "127.0.0.1",
    SELFHOST_PORT: "0",
    SELFHOST_ORIGIN: "https://dori.ninehills.tech",
    SELFHOST_DATA_DIR: dir,
    SELFHOST_RELEASES_DIR: join(dir, "releases"),
    SELFHOST_WEB_DIR: webDir,
    SELFHOST_LANDING_DIR: landingDir,
    ...extraEnv,
  });
  const running = startSelfhostServer({ config, relay });
  const harness = { dir, running, csp };
  active.push(harness);
  return harness;
}

afterEach(() => {
  while (active.length > 0) {
    const item = active.pop();
    if (item === undefined) continue;
    item.running.close();
    rmSync(item.dir, { recursive: true, force: true });
  }
});

describe("selfhost unified server, static hosting, storage-mark, and health", () => {
  test("serves /healthz compatible with probe-web.ts and subsystem health endpoints", async () => {
    const { running } = startHarness();

    const health = await fetch(`${running.url}/healthz`);
    expect(health.status).toBe(200);
    expect(health.headers.get("content-type")).toBe("application/json");
    expect(health.headers.get("cache-control")).toBe("no-store");
    expect(await health.text()).toBe('{"ok":true,"service":"doriface-web"}');

    const telemetryHealth = await fetch(`${running.url}/healthz/telemetry`);
    expect(telemetryHealth.status).toBe(200);
    expect(await telemetryHealth.json()).toEqual({ ok: true, service: "doriface-telemetry" });

    const getHealth = await fetch(`${running.url}/healthz/get`);
    expect(getHealth.status).toBe(200);
    expect(await getHealth.json()).toEqual({ ok: true, service: "doriface-get" });

    const relayHealth = await fetch(`${running.url}/healthz/relay`);
    expect(relayHealth.status).toBe(503);

    const mcpHealth = await fetch(`${running.url}/healthz/mcp`);
    expect(mcpHealth.status).toBe(200);
    expect(await mcpHealth.json()).toEqual({ ok: true, enabled: false });
  });

  test("isolates /.well-known/* 404, relaxes COOP only on /oauth/authorize, and toggles MCP via SELFHOST_MCP_ENABLED", async () => {
    const disabled = startHarness();
    expect((await fetch(`${disabled.running.url}/.well-known/unknown-probe`)).status).toBe(404);
    expect((await fetch(`${disabled.running.url}/.well-known/oauth-authorization-server`)).status).toBe(404);
    expect((await fetch(`${disabled.running.url}/mcp`, { method: "POST" })).status).toBe(404);

    const rootDisabled = await fetch(`${disabled.running.url}/`, { headers: { Accept: "text/html" } });
    expect(rootDisabled.status).toBe(200);
    expect(rootDisabled.headers.get("cross-origin-opener-policy")).toBe("same-origin");

    const authDisabled = await fetch(`${disabled.running.url}/oauth/authorize?client_id=test`);
    expect(authDisabled.status).toBe(200);
    expect(authDisabled.headers.get("cross-origin-opener-policy")).toBe("unsafe-none");
    expect(authDisabled.headers.get("cache-control")).toBe("no-store");
    expect(await authDisabled.text()).toContain("/assets/app.js");

    const enabled = startHarness(undefined, { SELFHOST_MCP_ENABLED: "1" });
    const mcpHealth = await fetch(`${enabled.running.url}/healthz/mcp`);
    expect(mcpHealth.status).toBe(200);
    expect(await mcpHealth.json()).toEqual({ ok: true, enabled: true });

    const unknownWellKnown = await fetch(`${enabled.running.url}/.well-known/does-not-exist`);
    expect(unknownWellKnown.status).toBe(404);
    expect(unknownWellKnown.headers.get("content-type")).toContain("application/json");

    const authEnabled = await fetch(`${enabled.running.url}/oauth/authorize?client_id=test`);
    expect(authEnabled.status).toBe(200);
    expect(authEnabled.headers.get("cross-origin-opener-policy")).toBe("unsafe-none");

    const pairEnabled = await fetch(`${enabled.running.url}/pair`);
    expect(pairEnabled.status).toBe(200);
    expect(pairEnabled.headers.get("cross-origin-opener-policy")).toBe("same-origin");
  });

  test("serves Web App assets, SPA fallback, _headers CSP, Landing pages, and blocks _headers/traversal", async () => {
    const { running, csp } = startHarness();

    const pairResp = await fetch(`${running.url}/pair`, {
      headers: { Accept: "text/html", "sec-fetch-mode": "navigate" },
    });
    expect(pairResp.status).toBe(200);
    expect(pairResp.headers.get("content-type")).toContain("text/html");
    expect(pairResp.headers.get("cache-control")).toContain("no-transform");
    expect(pairResp.headers.get("x-content-type-options")).toBe("nosniff");
    expect(pairResp.headers.get("content-security-policy")).toBe(csp);
    expect(await pairResp.text()).toContain("/assets/app.js");

    const assetResp = await fetch(`${running.url}/assets/app.js`);
    expect(assetResp.status).toBe(200);
    expect(assetResp.headers.get("cache-control")).toContain("immutable");
    expect(assetResp.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(assetResp.headers.get("access-control-allow-origin")).toBeNull();

    // Public icons allow cross-origin embedding (Gemini / ChatGPT / Claude MCP logo fetch) and /favicon.ico falls back to favicon-32.png.
    const iconResponses = await Promise.all(
      ["/icon-192.png", "/icon-maskable-192.png", "/icon.svg"].map((iconPath) => fetch(`${running.url}${iconPath}`)),
    );
    for (const iconResp of iconResponses) {
      expect(iconResp.status).toBe(200);
      expect(iconResp.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
      expect(iconResp.headers.get("access-control-allow-origin")).toBe("*");
    }

    const faviconResp = await fetch(`${running.url}/favicon.ico`);
    expect(faviconResp.status).toBe(200);
    expect(faviconResp.headers.get("content-type")).toBe("image/png");
    expect(faviconResp.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(faviconResp.headers.get("access-control-allow-origin")).toBe("*");
    expect(new Uint8Array(await faviconResp.arrayBuffer())).toEqual(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]),
    );

    const swResp = await fetch(`${running.url}/sw.js`);
    expect(swResp.status).toBe(200);
    expect(swResp.headers.get("cache-control")).toBe("no-store, no-cache, must-revalidate");
    expect(swResp.headers.get("cdn-cache-control")).toBe("no-store");

    const manifestResp = await fetch(`${running.url}/manifest.webmanifest`);
    expect(manifestResp.status).toBe(200);
    expect(manifestResp.headers.get("content-type")).toBe("application/manifest+json");
    expect(manifestResp.headers.get("cache-control")).toBe("no-store, no-cache, must-revalidate");
    expect(manifestResp.headers.get("cdn-cache-control")).toBe("no-store");

    const buildResp = await fetch(`${running.url}/build.json`);
    expect(buildResp.status).toBe(200);
    expect(buildResp.headers.get("cache-control")).toBe("no-store, no-cache, must-revalidate");
    expect(buildResp.headers.get("cdn-cache-control")).toBe("no-store");

    const headersLeak = await fetch(`${running.url}/_headers`);
    expect(headersLeak.status).toBe(404);

    const traversal = await fetch(`${running.url}/..%2f..%2fetc%2fpasswd`);
    expect(traversal.status).toBe(404);

    // Landing pages served from landingDir.
    const privacyResp = await fetch(`${running.url}/privacy/`);
    expect(privacyResp.status).toBe(200);
    expect(await privacyResp.text()).toContain("Privacy Policy");

    const telemetryPage = await fetch(`${running.url}/telemetry`);
    expect(telemetryPage.status).toBe(200);
    expect(await telemetryPage.text()).toContain("Telemetry Notice");

    const ogResp = await fetch(`${running.url}/og.png`);
    expect(ogResp.status).toBe(200);
    expect(ogResp.headers.get("content-type")).toBe("image/png");
    expect(ogResp.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(ogResp.headers.get("access-control-allow-origin")).toBe("*");
  });

  test("handles /storage-mark GET, POST, DELETE and same-origin checks", async () => {
    const { running } = startHarness();

    const empty = await fetch(`${running.url}/storage-mark`);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ paired: false, container: null, kept: null });

    // Cross-origin POST is refused with 403.
    const crossOrigin = await fetch(`${running.url}/storage-mark`, {
      method: "POST",
      headers: { Origin: "https://evil.example" },
      body: JSON.stringify({ container: "app", kept: "kept" }),
    });
    expect(crossOrigin.status).toBe(403);

    // Same-origin POST sets HttpOnly SameSite=Strict cookie.
    const setResp = await fetch(`${running.url}/storage-mark`, {
      method: "POST",
      headers: { Origin: running.url, "content-type": "application/json" },
      body: JSON.stringify({ container: "app", kept: "kept" }),
    });
    expect(setResp.status).toBe(204);
    const cookie = setResp.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("doriterm-paired=app.kept;");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");

    // Configured HTTPS origin behind reverse proxy is also accepted.
    const proxiedPost = await fetch(`${running.url}/storage-mark`, {
      method: "POST",
      headers: { Origin: "https://dori.ninehills.tech", "X-Forwarded-Proto": "https" },
      body: "",
    });
    expect(proxiedPost.status).toBe(204);
    expect(proxiedPost.headers.get("set-cookie")).toContain("doriterm-paired=1;");

    // GET reads back cookie.
    const readBack = await fetch(`${running.url}/storage-mark`, {
      headers: { Cookie: "doriterm-paired=app.kept" },
    });
    expect(readBack.status).toBe(200);
    expect(await readBack.json()).toEqual({ paired: true, container: "app", kept: "kept" });

    // Invalid body -> 400.
    const badBody = await fetch(`${running.url}/storage-mark`, {
      method: "POST",
      headers: { Origin: running.url },
      body: JSON.stringify({ container: "bogus", kept: "kept" }),
    });
    expect(badBody.status).toBe(400);

    // DELETE clears cookie.
    const cleared = await fetch(`${running.url}/storage-mark`, {
      method: "DELETE",
      headers: { Origin: running.url },
    });
    expect(cleared.status).toBe(204);
    expect(cleared.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  test("mounts StandaloneRelay HTTP and WebSocket routes directly on the single Bun.serve instance", async () => {
    const relay: StandaloneRelay = {
      websocket: {
        message(ws, message): void {
          ws.send(`echo:${String(message)}`);
        },
      },
      handleFetch(req, server): Response | undefined {
        const { pathname } = new URL(req.url);
        if (pathname === "/v1/pair/slot-1") {
          return new Response(JSON.stringify({ slot: "slot-1" }), {
            headers: { "Content-Type": "application/json" },
          });
        }
        if (pathname === "/v1/host/test-host") {
          const upgraded = server.upgrade(req, {
            data: { kind: "reject", code: 1000, reason: "echo" },
          });
          if (upgraded) return undefined;
          return new Response("upgrade required", { status: 426 });
        }
        return undefined;
      },
      healthPayload(): Record<string, unknown> {
        return { version: "0.0.0", hosts: 1 };
      },
      close(): void {},
    };

    const { running } = startHarness(relay);

    const health = await fetch(`${running.url}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, service: "doriface-web", version: "0.0.0", hosts: 1 });

    const relayHealth = await fetch(`${running.url}/healthz/relay`);
    expect(relayHealth.status).toBe(200);
    expect(await relayHealth.json()).toEqual({ ok: true, service: "doriface-relay", version: "0.0.0", hosts: 1 });

    const pairResp = await fetch(`${running.url}/v1/pair/slot-1`);
    expect(pairResp.status).toBe(200);
    expect(await pairResp.json()).toEqual({ slot: "slot-1" });

    // Real WebSocket round-trip through the mounted relay handler.
    const wsUrl = `${running.url.replace("http://", "ws://")}/v1/host/test-host`;
    const reply = await new Promise<string>((resolveReply, rejectReply) => {
      const ws = new WebSocket(wsUrl);
      ws.addEventListener("open", () => ws.send("ping-frame"));
      ws.addEventListener("message", (event) => {
        ws.close();
        resolveReply(String(event.data));
      });
      ws.addEventListener("error", () => rejectReply(new Error("ws error")));
    });
    expect(reply).toBe("echo:ping-frame");
  });

  test("serves /get and GitHub Releases fallback on /dl/:key before any local release is published", async () => {
    const { running } = startHarness();

    const getResp = await fetch(`${running.url}/get`);
    expect(getResp.status).toBe(200);
    const html = await getResp.text();
    expect(html).toContain("curl -fsSL https://dori.ninehills.tech | sh");
    expect(html).toContain('href="/dl/mac-arm64.dmg"');
    expect(html).toContain('href="/dl/win-x64.exe"');
    expect(html).toContain('href="/dl/linux-x64.AppImage"');
    expect(html).toContain('href="/dl/host-linux-x64"');
    expect(html).toContain("https://github.com/ninehills/doriterm/releases");

    const desktopDl = await fetch(`${running.url}/dl/mac-arm64.dmg`, { redirect: "manual" });
    expect(desktopDl.status).toBe(302);
    expect(desktopDl.headers.get("x-doriterm-source")).toBe("github-fallback");
    expect(desktopDl.headers.get("location")).toBe("https://github.com/ninehills/doriterm/releases/latest");

    const hostDl = await fetch(`${running.url}/dl/host-linux-x64`, { redirect: "manual" });
    expect(hostDl.status).toBe(302);
    expect(hostDl.headers.get("x-doriterm-source")).toBe("github-fallback");
    expect(hostDl.headers.get("location")).toBe(
      "https://github.com/ninehills/doriterm/releases/latest/download/doriface-host-linux-x64",
    );
  });

  test("parseSelfhostConfig parses explicit CLI flags and env without hidden leaks", () => {
    const cfg = parseSelfhostConfig(
      {
        SELFHOST_PORT: "9090",
        SELFHOST_ORIGIN: "https://custom.example.com/",
        SELFHOST_DATA_DIR: "/tmp/dori-data",
        STATS_TOKEN: "tok123",
      },
      ["--port", "8095", "--host", "127.0.0.1"],
    );
    expect(cfg.host).toBe("127.0.0.1");
    expect(cfg.port).toBe(8095);
    expect(cfg.origin).toBe("https://custom.example.com");
    expect(cfg.telemetryDbPath).toBe("/tmp/dori-data/telemetry.sqlite");
    expect(cfg.downloadsDbPath).toBe("/tmp/dori-data/downloads.sqlite");
    expect(cfg.relayDbPath).toBe("/tmp/dori-data/relay.sqlite");
    expect(cfg.statsToken).toBe("tok123");
    expect(cfg.mcpGateway).toBeUndefined();

    const mcpCfg = parseSelfhostConfig(
      {
        SELFHOST_ORIGIN: "https://custom.example.com/",
        SELFHOST_DATA_DIR: "/tmp/dori-data",
        SELFHOST_MCP_ENABLED: "1",
      },
      ["--port", "8095"],
    );
    expect(mcpCfg.mcpGateway?.origin).toBe("https://custom.example.com");
    expect(mcpCfg.mcpGateway?.dbPath).toBe("/tmp/dori-data/mcp.sqlite");
    expect(mcpCfg.mcpGateway?.localRelayUrl).toBe("http://127.0.0.1:8095");
  });
});
