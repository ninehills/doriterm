import { afterEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { releasePublicKey, verifyRelease } from "../../../packages/crypto/src/release.ts";
import { parseHostManifest } from "../../host/src/self-update/manifest.ts";
import {
  packageCoreMirror,
  stageDesktopArtifacts,
  stampInstallScript,
  writeSignedReleaseArtifacts,
} from "../scripts/build-release.ts";
import { parseSelfhostConfig } from "./config.ts";
import { type RunningSelfhostServer, startSelfhostServer } from "./server.ts";

interface DistHarness {
  readonly dir: string;
  readonly running: RunningSelfhostServer;
  readonly publicKey: string;
  readonly version: string;
  readonly coreVersion: string;
}

function extractInlineScriptHash(html: string): string {
  const match = /<script>([\s\S]*?)<\/script>/.exec(html);
  if (match?.[1] === undefined) throw new Error("expected inline copy script in /get");
  return `sha256-${createHash("sha256").update(match[1]).digest("base64")}`;
}

const active: DistHarness[] = [];

function createDistHarness(): DistHarness {
  const dir = mkdtempSync(join(tmpdir(), "dori-selfhost-dist-"));
  const releasesDir = join(dir, "releases");
  const webDir = join(dir, "web");
  const landingDir = join(dir, "landing");
  const version = "0.1.47";
  const coreVersion = "0.1.22";
  const origin = "https://dori.ninehills.tech";
  const secretKey = new Uint8Array(randomBytes(32));
  const publicKey = releasePublicKey(secretKey);

  mkdirSync(join(releasesDir, "releases", `v${version}`), { recursive: true });
  mkdirSync(webDir, { recursive: true });
  mkdirSync(landingDir, { recursive: true });

  writeFileSync(join(webDir, "index.html"), "<!doctype html><html><body>Doriterm Web SPA</body></html>");

  // Populate release version directory with host binary, desktop feed, and stamped install.sh.
  const hostPayload = Buffer.from("#!/bin/sh\necho doriface-host-test-binary\n");
  writeFileSync(join(releasesDir, "releases", `v${version}`, "doriface-host-linux-x64"), hostPayload);

  const installTemplate = `#!/bin/sh\nGET_ORIGIN="\${DORIFACE_GET_ORIGIN:-https://get.doriterm.com}"\nrelease="__DORIFACE_RELEASE__"\necho "install $release from $GET_ORIGIN"\n`;
  const stamped = stampInstallScript(installTemplate, version, origin);
  writeFileSync(join(releasesDir, "releases", `v${version}`, "install.sh"), stamped);
  writeFileSync(join(releasesDir, "install.sh"), stamped);

  const desktopFeed = [
    `version: ${version}`,
    "files:",
    `  - url: Doriterm-${version}-x86_64.AppImage`,
    "    sha512: fakehash",
    "    size: 1234",
    `path: Doriterm-${version}-x86_64.AppImage`,
    "releaseDate: '2026-12-10T00:00:00.000Z'",
    "",
  ].join("\n");
  writeFileSync(join(releasesDir, "releases", `v${version}`, "latest-linux.yml"), desktopFeed);
  writeFileSync(join(releasesDir, "releases", `v${version}`, `Doriterm-${version}-x86_64.AppImage`), "appimage-bytes");

  writeSignedReleaseArtifacts({
    releasesRoot: releasesDir,
    version,
    channel: "stable",
    origin,
    secretKey,
  });

  // Package a real executable shell script as herdr-core to test core mirror packaging & serving.
  const fakeHc = join(dir, "fake-hc");
  writeFileSync(fakeHc, `#!/bin/sh\necho "hc ${coreVersion}"\n`);
  chmodSync(fakeHc, 0o755);
  packageCoreMirror({
    releasesRoot: releasesDir,
    origin,
    secretKey,
    hcBin: fakeHc,
  });

  const config = parseSelfhostConfig({
    SELFHOST_HOST: "127.0.0.1",
    SELFHOST_PORT: "0",
    SELFHOST_ORIGIN: origin,
    SELFHOST_DATA_DIR: dir,
    SELFHOST_RELEASES_DIR: releasesDir,
    SELFHOST_WEB_DIR: webDir,
    SELFHOST_LANDING_DIR: landingDir,
  });
  const running = startSelfhostServer({ config });
  const harness = { dir, running, publicKey, version, coreVersion };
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

describe("selfhost distribution and download stats", () => {
  test("splits GET / cleanly across curl, wget, browser, and probe-web.ts", async () => {
    const { running, version } = createDistHarness();

    const curlResp = await fetch(`${running.url}/`, {
      headers: { "User-Agent": "curl/8.5.0", Accept: "*/*" },
    });
    expect(curlResp.status).toBe(200);
    expect(curlResp.headers.get("vary")).toBe("User-Agent, Accept");
    expect(curlResp.headers.get("cache-control")).toBe("no-cache");
    const curlBody = await curlResp.text();
    expect(curlBody).toContain(`release="v${version}"`);
    expect(curlBody).toContain("https://dori.ninehills.tech");

    const wgetResp = await fetch(`${running.url}/`, {
      headers: { "User-Agent": "Wget/1.21.4", Accept: "*/*" },
    });
    expect(wgetResp.status).toBe(200);
    expect(wgetResp.headers.get("vary")).toBe("User-Agent, Accept");
    expect(await wgetResp.text()).toContain(`release="v${version}"`);

    const browserResp = await fetch(`${running.url}/`, {
      headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64)", Accept: "text/html,application/xhtml+xml" },
    });
    expect(browserResp.status).toBe(200);
    expect(browserResp.headers.get("vary")).toBe("User-Agent, Accept");
    expect(browserResp.headers.get("content-type")).toContain("text/html");
    expect(await browserResp.text()).toContain("Doriterm Web SPA");

    // Matches .github/scripts/probe-web.ts (Bun User-Agent with Accept: text/html).
    const probeResp = await fetch(`${running.url}/`, {
      headers: { "User-Agent": "Bun/1.4.5", Accept: "text/html", "sec-fetch-mode": "navigate" },
    });
    expect(probeResp.status).toBe(200);
    expect(probeResp.headers.get("content-type")).toContain("text/html");
    expect(await probeResp.text()).toContain("Doriterm Web SPA");
  });

  test("serves /install.sh, /dl/:target, /v/:ver/:file with Range, Ed25519 signatures, desktop feed, core mirror, and download stats", async () => {
    const { running, publicKey, version, coreVersion } = createDistHarness();

    const installResp = await fetch(`${running.url}/install.sh`);
    expect(installResp.status).toBe(200);
    expect(installResp.headers.get("cache-control")).toBe("no-cache");
    expect(await installResp.text()).toContain(`release="v${version}"`);

    const dlResp = await fetch(`${running.url}/dl/host-linux-x64`, { redirect: "manual" });
    expect(dlResp.status).toBe(302);
    expect(dlResp.headers.get("x-doriterm-source")).toBe("local");
    const location = dlResp.headers.get("location") ?? "";
    expect(location).toBe(`https://dori.ninehills.tech/v/${version}/doriface-host-linux-x64?via=dl&channel=stable`);

    const localDesktopDl = await fetch(`${running.url}/dl/linux-x64.AppImage`, { redirect: "manual" });
    expect(localDesktopDl.status).toBe(302);
    expect(localDesktopDl.headers.get("x-doriterm-source")).toBe("local");
    expect(localDesktopDl.headers.get("location")).toBe(
      `https://dori.ninehills.tech/v/${version}/Doriterm-${version}-x86_64.AppImage?via=dl&channel=stable`,
    );

    const missingDesktopDl = await fetch(`${running.url}/dl/mac-arm64.dmg`, { redirect: "manual" });
    expect(missingDesktopDl.status).toBe(302);
    expect(missingDesktopDl.headers.get("x-doriterm-source")).toBe("github-fallback");
    expect(missingDesktopDl.headers.get("cache-control")).toBe("no-store");
    expect(missingDesktopDl.headers.get("location")).toBe(
      `https://github.com/ninehills/doriterm/releases/download/v${version}/Doriterm-${version}-arm64.dmg`,
    );

    const missingWinDl = await fetch(`${running.url}/dl/win-x64.exe`, { redirect: "manual" });
    expect(missingWinDl.status).toBe(302);
    expect(missingWinDl.headers.get("x-doriterm-source")).toBe("github-fallback");
    expect(missingWinDl.headers.get("location")).toBe(
      `https://github.com/ninehills/doriterm/releases/download/v${version}/Doriterm-${version}-x64-setup.exe`,
    );

    const missingHostDl = await fetch(`${running.url}/dl/host-mac-arm64`, { redirect: "manual" });
    expect(missingHostDl.status).toBe(302);
    expect(missingHostDl.headers.get("x-doriterm-source")).toBe("github-fallback");
    expect(missingHostDl.headers.get("location")).toBe(
      `https://github.com/ninehills/doriterm/releases/download/v${version}/doriface-host-mac-arm64`,
    );

    const unknownDl = await fetch(`${running.url}/dl/not-a-real-target`, { redirect: "manual" });
    expect(unknownDl.status).toBe(404);

    const redirectedUrl = new URL(location);
    const binResp = await fetch(`${running.url}${redirectedUrl.pathname}${redirectedUrl.search}`);
    expect(binResp.status).toBe(200);
    expect(binResp.headers.get("cache-control")).toContain("immutable");
    const binText = await binResp.text();
    expect(binText).toContain("doriface-host-test-binary");

    // Range request on release file.
    const rangeResp = await fetch(`${running.url}/v/${version}/doriface-host-linux-x64`, {
      headers: { Range: "bytes=0-8" },
    });
    expect(rangeResp.status).toBe(206);
    expect(rangeResp.headers.get("content-range")).toMatch(/^bytes 0-8\//);
    expect(await rangeResp.text()).toBe("#!/bin/sh");

    // Verify SHA256SUMS.txt + Ed25519 signature.
    const sumsBytes = new Uint8Array(await (await fetch(`${running.url}/v/${version}/SHA256SUMS.txt`)).arrayBuffer());
    const sumsSig = await (await fetch(`${running.url}/v/${version}/SHA256SUMS.txt.sig`)).text();
    expect(verifyRelease(sumsBytes, sumsSig, [publicKey])).toBe(true);

    // Verify host signed manifest.
    const hostManifestBytes = new Uint8Array(
      await (await fetch(`${running.url}/host/stable/manifest.json`)).arrayBuffer(),
    );
    const hostManifestSig = await (await fetch(`${running.url}/host/stable/manifest.json.sig`)).text();
    expect(verifyRelease(hostManifestBytes, hostManifestSig, [publicKey])).toBe(true);
    const parsedHostManifest = parseHostManifest(new TextDecoder().decode(hostManifestBytes));
    expect(parsedHostManifest?.version).toBe(version);
    expect(parsedHostManifest?.targets["linux-x64"]?.url).toBe(
      `https://dori.ninehills.tech/host/stable/${version}/doriface-host-linux-x64`,
    );

    // Verify desktop feed rewrite with version prefix and stagingPercentage.
    const feedResp = await fetch(`${running.url}/desktop/stable/latest-linux.yml`);
    expect(feedResp.status).toBe(200);
    const feedBody = await feedResp.text();
    expect(feedBody).toContain(`url: ${version}/Doriterm-${version}-x86_64.AppImage`);
    expect(feedBody).toContain("stagingPercentage: 100");

    // Verify herdr-core signed mirror.
    const coreLatestBytes = new Uint8Array(await (await fetch(`${running.url}/core/latest.json`)).arrayBuffer());
    const coreSig = await (await fetch(`${running.url}/core/${coreVersion}/manifest.json.sig`)).text();
    expect(verifyRelease(coreLatestBytes, coreSig, [publicKey])).toBe(true);
    const coreManifest = JSON.parse(new TextDecoder().decode(coreLatestBytes)) as {
      version: string;
      targets: Record<string, { url: string; sha256: string }>;
    };
    expect(coreManifest.version).toBe(coreVersion);
    const targetKey = Object.keys(coreManifest.targets)[0];
    expect(targetKey).toBeDefined();
    if (targetKey !== undefined) {
      const archiveResp = await fetch(`${running.url}/core/${coreVersion}/herdr-core-${targetKey}.tar.gz`);
      expect(archiveResp.status).toBe(200);
      expect((await archiveResp.arrayBuffer()).byteLength).toBeGreaterThan(20);
    }

    // QA-tagged downloads and HEAD requests are excluded from download stats.
    const qaResp = await fetch(`${running.url}/install.sh`, {
      headers: { "User-Agent": "doriterm-install-qa test" },
    });
    expect(qaResp.status).toBe(200);
    const headResp = await fetch(`${running.url}/install.sh`, { method: "HEAD" });
    expect(headResp.status).toBe(200);

    // Verify SQLite download statistics.
    const statsResp = await fetch(`${running.url}/stats/downloads`);
    expect(statsResp.status).toBe(200);
    const stats = (await statsResp.json()) as {
      downloads: number;
      checks: number;
      byKind: Record<string, number>;
    };
    expect(stats.byKind["installer"]).toBe(1);
    expect(stats.byKind["host"]).toBe(2); // full GET + bytes=0-8 GET
    expect(stats.byKind["checksums"]).toBe(1);
    expect(stats.checks).toBe(2); // host manifest + desktop feed
    expect(stats.byKind["desktop"]).toBe(2);
    expect(stats.downloads).toBe(6);
  });

  test("serves browser-readable install & download page at GET /get and /get/", async () => {
    const { running, version } = createDistHarness();

    for (const path of ["/get", "/get/"]) {
      // oxlint-disable-next-line no-await-in-loop -- sequential assertions per route variant
      const response = await fetch(`${running.url}${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(response.headers.get("cache-control")).toBe("no-cache");
      expect(response.headers.get("vary")).toBe("Accept-Language");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("content-security-policy")).toContain("script-src 'sha256-");
      // oxlint-disable-next-line no-await-in-loop -- read body sequentially
      const html = await response.text();
      expect(html).toContain('<html lang="en">');
      expect(html).toContain('href="/get?lang=zh"');
      expect(html).toContain(">中文</a>");
      expect(html).toContain('data-copied="Copied"');
      expect(html).toContain(`v${version}`);
      expect(html).toContain("curl -fsSL https://dori.ninehills.tech | sh");
      expect(html).toContain("curl -fsSL https://dori.ninehills.tech/install.sh | sh");
      expect(html).toContain('href="/dl/host-linux-x64"');
      expect(html).toContain('href="/dl/host-linux-arm64"');
      expect(html).toContain('href="/dl/host-mac-x64"');
      expect(html).toContain('href="/dl/host-mac-arm64"');
      expect(html).toContain('href="/dl/mac-arm64.dmg"');
      expect(html).toContain('href="/dl/mac-arm64.zip"');
      expect(html).not.toContain('href="/dl/mac-x64.dmg"');
      expect(html).not.toContain('href="/dl/mac-x64.zip"');
      expect(html).toContain('href="/dl/linux-x64.AppImage"');
      expect(html).toContain('href="/dl/linux-x64.deb"');
      expect(html).toContain('href="/dl/linux-arm64.AppImage"');
      expect(html).toContain('href="/dl/linux-arm64.deb"');
      expect(html).toContain('href="/dl/win-x64.exe"');
      expect(html).toContain('href="/dl/win-arm64.exe"');
      expect(html).toContain("https://github.com/ninehills/doriterm/releases");
      expect(html).toContain(
        `href="/dl/linux-x64.AppImage">x64 (.AppImage)</a> <code>Doriterm-${version}-x86_64.AppImage</code> <span class="badge local">Self-hosted</span>`,
      );
      expect(html).toContain(
        `href="/dl/mac-arm64.dmg">Apple Silicon (.dmg)</a> <code>Doriterm-${version}-arm64.dmg</code> <span class="badge fallback">GitHub Releases</span>`,
      );
      expect(html).toContain(
        'href="/dl/host-linux-x64">Linux x64</a> <code>doriface-host-linux-x64</code> <span class="badge local">Self-hosted</span>',
      );
      expect(html).toContain(`/v/${version}/SHA256SUMS.txt`);
      expect(html).toContain(`/v/${version}/SHA256SUMS.txt.sig`);
      expect(html).toContain('href="/host/stable/manifest.json"');
      expect(html).toContain('href="/core/latest.json"');
      expect(html).toContain('href="/"');
      expect(html).toContain('href="/privacy/"');
      expect(html).toContain('href="/telemetry/"');
      expect(html).not.toContain("doriterm.com");
      expect(html).not.toContain("omo.dev");
    }

    const headResp = await fetch(`${running.url}/get`, { method: "HEAD" });
    expect(headResp.status).toBe(200);
    expect(headResp.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(headResp.headers.get("vary")).toBe("Accept-Language");
    expect(await headResp.text()).toBe("");
  });

  test("serves bilingual /get honoring ?lang, Cookie, Accept-Language, Vary, and CSP script hash", async () => {
    const { running, version } = createDistHarness();

    // ?lang=zh renders Chinese even with Accept-Language: en-US.
    const zhQueryResp = await fetch(`${running.url}/get?lang=zh`, {
      headers: { "Accept-Language": "en-US,en;q=0.9" },
    });
    expect(zhQueryResp.status).toBe(200);
    expect(zhQueryResp.headers.get("vary")).toBe("Accept-Language");
    const zhCsp = zhQueryResp.headers.get("content-security-policy") ?? "";
    const zhHtml = await zhQueryResp.text();
    expect(zhCsp).toContain(`script-src '${extractInlineScriptHash(zhHtml)}'`);
    expect(zhHtml).toContain('<html lang="zh-CN">');
    expect(zhHtml).toContain(`<title>安装 Doriterm v${version}</title>`);
    expect(zhHtml).toContain('href="/get?lang=en"');
    expect(zhHtml).toContain(">English</a>");
    expect(zhHtml).toContain("一键 CLI 安装（Linux 与 macOS）");
    expect(zhHtml).toContain("加入现有集群");
    expect(zhHtml).toContain(`桌面客户端 (v${version})`);
    expect(zhHtml).toContain(`CLI / 宿主二进制文件 (v${version})`);
    expect(zhHtml).toContain("校验和与签名");
    expect(zhHtml).toContain('data-copied="已复制">复制</button>');
    expect(zhHtml).toContain('<span class="badge local">自托管源</span>');
    expect(zhHtml).toContain('<span class="badge fallback">GitHub Releases</span>');
    expect(zhHtml).toContain(">打开网页版 &rarr;</a>");
    expect(zhHtml).toContain(">隐私</a>");
    expect(zhHtml).toContain(">遥测</a>");

    // Accept-Language: zh-CN,zh;q=0.9 serves Chinese when no ?lang or cookie is provided.
    const acceptZhResp = await fetch(`${running.url}/get`, {
      headers: { "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8" },
    });
    expect(acceptZhResp.status).toBe(200);
    expect(acceptZhResp.headers.get("vary")).toBe("Accept-Language");
    const acceptZhHtml = await acceptZhResp.text();
    expect(acceptZhHtml).toContain('<html lang="zh-CN">');
    expect(acceptZhHtml).toContain("安装 Doriterm");

    // Cookie overrides Accept-Language, and ?lang=en overrides both Cookie and Accept-Language.
    const cookieZhResp = await fetch(`${running.url}/get`, {
      headers: { Cookie: "doriterm-lang=zh-CN", "Accept-Language": "en-US,en;q=0.9" },
    });
    expect(await cookieZhResp.text()).toContain('<html lang="zh-CN">');

    const enQueryResp = await fetch(`${running.url}/get?lang=en`, {
      headers: { Cookie: "doriterm-lang=zh-CN", "Accept-Language": "zh-CN,zh;q=0.9" },
    });
    expect(enQueryResp.status).toBe(200);
    expect(enQueryResp.headers.get("vary")).toBe("Accept-Language");
    const enCsp = enQueryResp.headers.get("content-security-policy") ?? "";
    const enHtml = await enQueryResp.text();
    expect(enCsp).toContain(`script-src '${extractInlineScriptHash(enHtml)}'`);
    expect(enCsp).toBe(zhCsp);
    expect(enHtml).toContain('<html lang="en">');
    expect(enHtml).toContain(`<title>Install Doriterm v${version}</title>`);
    expect(enHtml).toContain('href="/get?lang=zh"');
    expect(enHtml).toContain(">中文</a>");
  });

  test("stages Desktop installers and feeds from --desktop-dir into signed releases", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dori-selfhost-desktop-stage-"));
    const desktopDir = join(dir, "desktop-out");
    const releasesDir = join(dir, "releases");
    const webDir = join(dir, "web");
    const landingDir = join(dir, "landing");
    const version = "0.1.48";
    const origin = "https://dori.ninehills.tech";
    const secretKey = new Uint8Array(randomBytes(32));
    const publicKey = releasePublicKey(secretKey);

    mkdirSync(desktopDir, { recursive: true });
    mkdirSync(webDir, { recursive: true });
    mkdirSync(landingDir, { recursive: true });
    writeFileSync(join(webDir, "index.html"), "<!doctype html><html><body>Web</body></html>");

    const macDmg = `Doriterm-${version}-arm64.dmg`;
    const winExe = `Doriterm-${version}-x64-setup.exe`;
    const macFeed = [
      `version: ${version}`,
      "files:",
      `  - url: Doriterm-${version}-arm64-mac.zip`,
      "    sha512: fakehash",
      "    size: 42",
      `path: Doriterm-${version}-arm64-mac.zip`,
      "releaseDate: '2026-12-10T00:00:00.000Z'",
      "",
    ].join("\n");
    writeFileSync(join(desktopDir, macDmg), "dmg-payload");
    writeFileSync(join(desktopDir, winExe), "exe-payload");
    writeFileSync(join(desktopDir, "latest-mac.yml"), macFeed);
    writeFileSync(join(desktopDir, "unrelated-notes.txt"), "ignore me");

    const versionDir = join(releasesDir, "releases", `v${version}`);
    const staged = stageDesktopArtifacts({ desktopDir, versionDir, version });
    expect(staged).toEqual([macDmg, winExe, "latest-mac.yml"].toSorted());

    const summary = writeSignedReleaseArtifacts({
      releasesRoot: releasesDir,
      version,
      channel: "stable",
      origin,
      secretKey,
    });
    expect(summary.files).toContain(macDmg);
    expect(summary.files).toContain(winExe);
    expect(summary.files).toContain("latest-mac.yml");
    expect(summary.files).not.toContain("unrelated-notes.txt");

    const config = parseSelfhostConfig({
      SELFHOST_HOST: "127.0.0.1",
      SELFHOST_PORT: "0",
      SELFHOST_ORIGIN: origin,
      SELFHOST_DATA_DIR: dir,
      SELFHOST_RELEASES_DIR: releasesDir,
      SELFHOST_WEB_DIR: webDir,
      SELFHOST_LANDING_DIR: landingDir,
    });
    const running = startSelfhostServer({ config });
    active.push({ dir, running, publicKey, version, coreVersion: "0.0.0" });

    const dmgDl = await fetch(`${running.url}/dl/mac-arm64.dmg`, { redirect: "manual" });
    expect(dmgDl.status).toBe(302);
    expect(dmgDl.headers.get("x-doriterm-source")).toBe("local");
    const dmgLocation = dmgDl.headers.get("location") ?? "";
    expect(dmgLocation).toBe(`${origin}/v/${version}/${macDmg}?via=dl&channel=stable`);

    const dmgPath = new URL(dmgLocation);
    const dmgBytes = await (await fetch(`${running.url}${dmgPath.pathname}${dmgPath.search}`)).text();
    expect(dmgBytes).toBe("dmg-payload");

    const sumsBytes = new Uint8Array(await (await fetch(`${running.url}/v/${version}/SHA256SUMS.txt`)).arrayBuffer());
    const sumsSig = await (await fetch(`${running.url}/v/${version}/SHA256SUMS.txt.sig`)).text();
    expect(verifyRelease(sumsBytes, sumsSig, [publicKey])).toBe(true);
    expect(new TextDecoder().decode(sumsBytes)).toContain(macDmg);
    expect(new TextDecoder().decode(sumsBytes)).toContain(winExe);

    const macFeedResp = await fetch(`${running.url}/desktop/stable/latest-mac.yml`);
    expect(macFeedResp.status).toBe(200);
    expect(await macFeedResp.text()).toContain(`url: ${version}/Doriterm-${version}-arm64-mac.zip`);
  });

  test("serves precompressed .gz sidecar for Accept-Encoding: gzip while keeping Range and SHA256SUMS intact", async () => {
    const { dir, running, publicKey, version } = createDistHarness();
    const versionDir = join(dir, "releases", "releases", `v${version}`);
    const rawPath = join(versionDir, "doriface-host-linux-x64");
    const gzPath = `${rawPath}.gz`;
    const rawBytes = readFileSync(rawPath);
    const gzBytes = readFileSync(gzPath);

    // Sidecar exists for uncompressed binary, not for already-compressed/text artifacts.
    expect(existsSync(gzPath)).toBe(true);
    expect(existsSync(join(versionDir, `Doriterm-${version}-x86_64.AppImage.gz`))).toBe(false);
    expect(existsSync(join(versionDir, "SHA256SUMS.txt.gz"))).toBe(false);
    expect(existsSync(join(versionDir, "install.sh.gz"))).toBe(false);

    // SHA256SUMS.txt excludes .gz sidecars and verifies with Ed25519.
    const sumsBytes = new Uint8Array(await (await fetch(`${running.url}/v/${version}/SHA256SUMS.txt`)).arrayBuffer());
    const sumsSig = await (await fetch(`${running.url}/v/${version}/SHA256SUMS.txt.sig`)).text();
    expect(verifyRelease(sumsBytes, sumsSig, [publicKey])).toBe(true);
    expect(new TextDecoder().decode(sumsBytes)).not.toContain(".gz");

    // Direct request for .gz sidecar is refused.
    const directGzResp = await fetch(`${running.url}/v/${version}/doriface-host-linux-x64.gz`);
    expect(directGzResp.status).toBe(404);

    // Accept-Encoding: gzip serves the precompressed sidecar with Content-Encoding: gzip, Vary, and distinct ETag.
    const gzipResp = await fetch(`${running.url}/v/${version}/doriface-host-linux-x64`, {
      headers: { "Accept-Encoding": "gzip, deflate" },
      decompress: false,
    });
    expect(gzipResp.status).toBe(200);
    expect(gzipResp.headers.get("content-encoding")).toBe("gzip");
    expect(gzipResp.headers.get("vary")).toContain("Accept-Encoding");
    expect(gzipResp.headers.get("content-length")).toBe(String(gzBytes.byteLength));
    expect(gzipResp.headers.get("content-disposition")).toBe('attachment; filename="doriface-host-linux-x64"');
    const gzipEtag = gzipResp.headers.get("etag") ?? "";
    expect(gzipEtag).toEndWith('-gz"');
    const wireBytes = new Uint8Array(await gzipResp.arrayBuffer());
    expect(Buffer.from(wireBytes).equals(gzBytes)).toBe(true);
    expect(gunzipSync(wireBytes).equals(rawBytes)).toBe(true);

    // HEAD with Accept-Encoding: gzip matches the compressed size and headers.
    const gzipHead = await fetch(`${running.url}/v/${version}/doriface-host-linux-x64`, {
      method: "HEAD",
      headers: { "Accept-Encoding": "gzip" },
    });
    expect(gzipHead.status).toBe(200);
    expect(gzipHead.headers.get("content-encoding")).toBe("gzip");
    expect(gzipHead.headers.get("vary")).toContain("Accept-Encoding");
    expect(gzipHead.headers.get("content-length")).toBe(String(gzBytes.byteLength));
    expect(await gzipHead.text()).toBe("");

    // Without gzip, serves raw bytes with Vary: Accept-Encoding and a separate ETag.
    const plainResp = await fetch(`${running.url}/v/${version}/doriface-host-linux-x64`, {
      headers: { "Accept-Encoding": "identity" },
      decompress: false,
    });
    expect(plainResp.status).toBe(200);
    expect(plainResp.headers.get("content-encoding")).toBeNull();
    expect(plainResp.headers.get("vary")).toContain("Accept-Encoding");
    expect(plainResp.headers.get("content-length")).toBe(String(rawBytes.byteLength));
    expect(plainResp.headers.get("etag")).not.toBe(gzipEtag);
    expect(Buffer.from(await plainResp.arrayBuffer()).equals(rawBytes)).toBe(true);

    // Range request always serves raw 206 even when Accept-Encoding: gzip is sent.
    const rangeGzipResp = await fetch(`${running.url}/v/${version}/doriface-host-linux-x64`, {
      headers: { "Accept-Encoding": "gzip", Range: "bytes=0-8" },
      decompress: false,
    });
    expect(rangeGzipResp.status).toBe(206);
    expect(rangeGzipResp.headers.get("content-encoding")).toBeNull();
    expect(rangeGzipResp.headers.get("vary")).toContain("Accept-Encoding");
    expect(rangeGzipResp.headers.get("content-range")).toBe(`bytes 0-8/${rawBytes.byteLength}`);
    expect(await rangeGzipResp.text()).toBe("#!/bin/sh");
  });

  test("blocks path traversal on distribution routes", async () => {
    const { running, version, coreVersion } = createDistHarness();

    const traversalUrls = [
      `/v/${version}/..%2f..%2fetc%2fpasswd`,
      `/v/..%2f/install.sh`,
      `/core/${coreVersion}/..%2flatest`,
      `/desktop/stable/..%2fsecret.yml`,
      `/host/stable/..%2fsecret.json`,
      `/v/${version}/.complete`,
    ];

    for (const path of traversalUrls) {
      // oxlint-disable-next-line no-await-in-loop -- sequential assertions per malformed path
      const response = await fetch(`${running.url}${path}`);
      expect(response.status).toBe(404);
    }
  });

  test("falls back to pointer.previous when the latest release has not published its desktop feed yet", async () => {
    const { dir, running } = createDistHarness();
    const releasesDir = join(dir, "releases");
    const prevVersion = "0.1.47";
    const nextVersion = "0.1.48";

    const macFeed = [
      `version: ${prevVersion}`,
      "files:",
      `  - url: Doriterm-${prevVersion}-arm64-mac.zip`,
      "    sha512: prevhash",
      "    size: 1024",
      `path: Doriterm-${prevVersion}-arm64-mac.zip`,
      "releaseDate: '2026-12-10T00:00:00.000Z'",
      "",
    ].join("\n");
    writeFileSync(join(releasesDir, "releases", `v${prevVersion}`, "latest-mac.yml"), macFeed);

    // Advance stable pointer to 0.1.48 with previous=0.1.47 before 0.1.48 has latest-mac.yml.
    mkdirSync(join(releasesDir, "releases", `v${nextVersion}`), { recursive: true });
    writeFileSync(
      join(releasesDir, "channels", "stable.json"),
      JSON.stringify({
        version: nextVersion,
        previous: prevVersion,
        rollout: 100,
        minimum: "0.1.10",
        publishedAt: "2026-12-10T10:00:00.000Z",
      }),
    );

    const fallbackResp = await fetch(`${running.url}/desktop/stable/latest-mac.yml`);
    expect(fallbackResp.status).toBe(200);
    const fallbackBody = await fallbackResp.text();
    expect(fallbackBody).toContain(`version: ${prevVersion}`);
    expect(fallbackBody).toContain(`url: ${prevVersion}/Doriterm-${prevVersion}-arm64-mac.zip`);
    expect(fallbackBody).toContain("stagingPercentage: 100");
    expect(fallbackBody).toContain("minimumVersion: 0.1.10");

    // Once 0.1.48 publishes its own latest-mac.yml, it serves 0.1.48 directly.
    const nextMacFeed = [
      `version: ${nextVersion}`,
      "files:",
      `  - url: Doriterm-${nextVersion}-arm64-mac.zip`,
      "    sha512: nexthash",
      "    size: 2048",
      `path: Doriterm-${nextVersion}-arm64-mac.zip`,
      "releaseDate: '2026-12-10T10:00:00.000Z'",
      "",
    ].join("\n");
    writeFileSync(join(releasesDir, "releases", `v${nextVersion}`, "latest-mac.yml"), nextMacFeed);
    const latestResp = await fetch(`${running.url}/desktop/stable/latest-mac.yml`);
    expect(latestResp.status).toBe(200);
    expect(await latestResp.text()).toContain(`url: ${nextVersion}/Doriterm-${nextVersion}-arm64-mac.zip`);

    // A yanked previous release is never served as fallback.
    rmSync(join(releasesDir, "releases", `v${nextVersion}`, "latest-mac.yml"));
    writeFileSync(join(releasesDir, "releases", `v${prevVersion}`, ".yanked"), "recalled\n");
    const yankedResp = await fetch(`${running.url}/desktop/stable/latest-mac.yml`);
    expect(yankedResp.status).toBe(404);
  });

  test("serves 206 multipart/byteranges for multi-range differential update requests", async () => {
    const { dir, running, version } = createDistHarness();
    const payload = "0123456789abcdefghijklmnopqrstuv";
    const zipName = `Doriterm-${version}-arm64-mac.zip`;
    writeFileSync(join(dir, "releases", "releases", `v${version}`, zipName), payload);

    const resp = await fetch(`${running.url}/desktop/stable/${version}/${zipName}`, {
      headers: { Range: "bytes=2-4, 10-11, 20-25, 30-" },
    });
    expect(resp.status).toBe(206);
    expect(resp.headers.get("accept-ranges")).toBe("bytes");
    expect(resp.headers.get("x-doriterm-source")).toBe("local");
    const contentType = resp.headers.get("content-type") ?? "";
    const boundary = /^multipart\/byteranges; boundary=(\S+)$/.exec(contentType)?.[1];
    if (boundary === undefined) throw new Error(`expected multipart/byteranges, got ${contentType}`);
    const body = await resp.text();
    expect(body.startsWith(`--${boundary}\r\n`)).toBe(true);
    expect(body.endsWith(`\r\n--${boundary}--\r\n`)).toBe(true);
    const inner = body.slice(0, -`\r\n--${boundary}--\r\n`.length);
    const parsedParts = inner
      .split(`--${boundary}\r\n`)
      .slice(1)
      .map((part) => {
        const [head = "", data = ""] = part.split("\r\n\r\n");
        return { range: /Content-Range: (.+)/.exec(head)?.[1] ?? "", data: data.replace(/\r\n$/, "") };
      });
    expect(parsedParts).toEqual([
      { range: "bytes 2-4/32", data: "234" },
      { range: "bytes 10-11/32", data: "ab" },
      { range: "bytes 20-25/32", data: "klmnop" },
      { range: "bytes 30-31/32", data: "uv" },
    ]);

    // Mismatched If-Range falls back to 200 full payload, per RFC 9110.
    const staleResp = await fetch(`${running.url}/desktop/stable/${version}/${zipName}`, {
      headers: { Range: "bytes=0-3, 10-12", "If-Range": '"stale-etag"' },
    });
    expect(staleResp.status).toBe(200);
    expect(await staleResp.text()).toBe(payload);

    // Multi-range on a file with a .gz sidecar serves raw 206 multipart/byteranges without gzip encoding.
    const gzMultiResp = await fetch(`${running.url}/v/${version}/doriface-host-linux-x64`, {
      headers: { "Accept-Encoding": "gzip", Range: "bytes=0-1, 10-14" },
      decompress: false,
    });
    expect(gzMultiResp.status).toBe(206);
    expect(gzMultiResp.headers.get("content-encoding")).toBeNull();
    expect(gzMultiResp.headers.get("content-type")).toMatch(/^multipart\/byteranges; boundary=\S+$/);
  });
});
