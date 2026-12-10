import { createHash } from "node:crypto";
import { dlFile, GITHUB_REPOSITORY } from "../../get/src/names.ts";

const COPY_SCRIPT = `document.addEventListener("click",function(e){var b=e.target&&e.target.closest?e.target.closest("[data-copy]"):null;if(!b)return;var t=b.getAttribute("data-copy")||"";if(!navigator.clipboard||!t)return;navigator.clipboard.writeText(t).then(function(){var orig=b.textContent;b.textContent=b.getAttribute("data-copied")||"Copied";setTimeout(function(){b.textContent=orig;},1500);});});`;

const COPY_SCRIPT_HASH = createHash("sha256").update(COPY_SCRIPT).digest("base64");

export type GetPageLocale = "en" | "zh-CN";

export const GET_PAGE_LOCALE_COOKIE = "doriterm-lang";

function parseLocaleTag(raw: string | null | undefined): GetPageLocale | undefined {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === undefined || normalized === "") return undefined;
  if (normalized === "zh" || normalized.startsWith("zh-") || normalized.startsWith("zh_")) return "zh-CN";
  if (normalized === "en" || normalized.startsWith("en-") || normalized.startsWith("en_")) return "en";
  return undefined;
}

function localeFromCookie(header: string | null): GetPageLocale | undefined {
  if (header === null || header.trim() === "") return undefined;
  let fallback: GetPageLocale | undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name === GET_PAGE_LOCALE_COOKIE) {
      const parsed = parseLocaleTag(value);
      if (parsed !== undefined) return parsed;
    } else if (name === "lang" && fallback === undefined) {
      fallback = parseLocaleTag(value);
    }
  }
  return fallback;
}

function localeFromAcceptLanguage(header: string | null): GetPageLocale {
  if (header === null || header.trim() === "") return "en";
  for (const part of header.split(",")) {
    const [rawTag = "", ...params] = part.trim().split(";");
    const parsed = parseLocaleTag(rawTag);
    if (parsed !== "zh-CN") continue;
    const rejected = params.some((param) => {
      const [key = "", value = ""] = param.trim().split("=");
      return key.trim().toLowerCase() === "q" && Number(value.trim()) === 0;
    });
    if (!rejected) return "zh-CN";
  }
  return "en";
}

/** Resolves `/get` page locale: `?lang=` query > locale cookie > `Accept-Language` header > `"en"`. */
export function resolveGetPageLocale(request: Request): GetPageLocale {
  const url = new URL(request.url);
  const fromQuery = parseLocaleTag(url.searchParams.get("lang"));
  if (fromQuery !== undefined) return fromQuery;
  const fromCookie = localeFromCookie(request.headers.get("Cookie"));
  if (fromCookie !== undefined) return fromCookie;
  return localeFromAcceptLanguage(request.headers.get("Accept-Language"));
}

export const GET_PAGE_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  `script-src 'sha256-${COPY_SCRIPT_HASH}'`,
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join("; ");

const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_REPOSITORY}/releases`;

interface DownloadItem {
  readonly key: string;
  readonly label: string;
}

interface DesktopGroup {
  readonly title: string;
  readonly items: readonly DownloadItem[];
}

const DESKTOP_GROUPS: readonly DesktopGroup[] = [
  {
    title: "macOS",
    items: [
      { key: "mac-arm64.dmg", label: "Apple Silicon (.dmg)" },
      { key: "mac-arm64.zip", label: "Apple Silicon (.zip)" },
      { key: "mac-x64.dmg", label: "Intel (.dmg)" },
      { key: "mac-x64.zip", label: "Intel (.zip)" },
    ],
  },
  {
    title: "Linux",
    items: [
      { key: "linux-x64.AppImage", label: "x64 (.AppImage)" },
      { key: "linux-x64.deb", label: "x64 (.deb)" },
      { key: "linux-arm64.AppImage", label: "ARM64 (.AppImage)" },
      { key: "linux-arm64.deb", label: "ARM64 (.deb)" },
    ],
  },
  {
    title: "Windows",
    items: [
      { key: "win-x64.exe", label: "x64 (.exe)" },
      { key: "win-arm64.exe", label: "ARM64 (.exe)" },
    ],
  },
];

const HOST_LINKS: readonly DownloadItem[] = [
  { key: "host-linux-x64", label: "Linux x64" },
  { key: "host-linux-arm64", label: "Linux ARM64" },
  { key: "host-mac-x64", label: "macOS Intel (x64)" },
  { key: "host-mac-arm64", label: "macOS Apple Silicon (ARM64)" },
];

interface GetPageCopy {
  readonly headingBase: string;
  readonly openWebApp: string;
  readonly switchHref: string;
  readonly switchLang: GetPageLocale;
  readonly switchLabel: string;
  readonly installerTitle: string;
  readonly installerSubtitleHtml: string;
  readonly copyLabel: string;
  readonly copiedLabel: string;
  readonly meshTitle: string;
  readonly meshSubtitle: string;
  readonly meshBrowserItemHtml: string;
  readonly meshMachineItemHtml: string;
  readonly desktopTitle: string;
  readonly desktopSubtitleHtml: string;
  readonly cliTitle: string;
  readonly checksumsTitle: string;
  readonly allReleasesLabel: string;
  readonly badgeLocal: string;
  readonly badgeFallback: string;
  readonly footerWebApp: string;
  readonly footerPrivacy: string;
  readonly footerTelemetry: string;
}

const COPY: Readonly<Record<GetPageLocale, GetPageCopy>> = {
  en: {
    headingBase: "Install Doriterm",
    openWebApp: "Open Web App",
    switchHref: "/get?lang=zh",
    switchLang: "zh-CN",
    switchLabel: "中文",
    installerTitle: "One-line CLI installer (Linux & macOS)",
    installerSubtitleHtml:
      "Downloads <code>doriface-host</code>, verifies its SHA-256 and Ed25519 signature, installs <code>hc</code>, and starts the host service.",
    copyLabel: "Copy",
    copiedLabel: "Copied",
    meshTitle: "Join an existing mesh",
    meshSubtitle: "Already running Doriterm on another machine? Join the mesh instead of single-host pairing:",
    meshBrowserItemHtml:
      '<strong>Add a browser or phone:</strong> open <strong>Devices &rarr; Connect a device &rarr; Phone or browser</strong> in Desktop (or run <code>doriface-host mesh pair</code> on any member), then open <a href="/">the Web App</a> and paste the invite or scan the QR code.',
    meshMachineItemHtml:
      "<strong>Add another computer or server:</strong> run <code>doriface-host mesh pair</code> on an existing member, then run <code>doriface-host mesh join &lt;link or code&gt;</code> on the new machine.",
    desktopTitle: "Desktop App",
    desktopSubtitleHtml: `Packages mirrored on this server download directly from here; other platforms redirect to <a href="${GITHUB_RELEASES_URL}">GitHub Releases</a>.`,
    cliTitle: "CLI / Host Binaries",
    checksumsTitle: "Checksums & signatures",
    allReleasesLabel: "All releases on GitHub",
    badgeLocal: "Self-hosted",
    badgeFallback: "GitHub Releases",
    footerWebApp: "Web App",
    footerPrivacy: "Privacy",
    footerTelemetry: "Telemetry",
  },
  "zh-CN": {
    headingBase: "安装 Doriterm",
    openWebApp: "打开网页版",
    switchHref: "/get?lang=en",
    switchLang: "en",
    switchLabel: "English",
    installerTitle: "一键 CLI 安装（Linux 与 macOS）",
    installerSubtitleHtml:
      "自动下载 <code>doriface-host</code>，校验 SHA-256 与 Ed25519 签名，安装 <code>hc</code> 并启动宿主服务。",
    copyLabel: "复制",
    copiedLabel: "已复制",
    meshTitle: "加入现有集群",
    meshSubtitle: "已在其他机器运行 Doriterm？可直接加入现有集群，无需单机配对：",
    meshBrowserItemHtml:
      '<strong>添加浏览器或手机：</strong>在桌面客户端打开 <strong>设备 &rarr; 连接设备 &rarr; 手机或浏览器</strong>（或在任意节点运行 <code>doriface-host mesh pair</code>），随后打开<a href="/">网页版</a>粘贴邀请链接或扫描二维码。',
    meshMachineItemHtml:
      "<strong>添加其他电脑或服务器：</strong>在现有节点运行 <code>doriface-host mesh pair</code>，然后在新机器上运行 <code>doriface-host mesh join &lt;链接或配对码&gt;</code>。",
    desktopTitle: "桌面客户端",
    desktopSubtitleHtml: `本服务器已镜像的安装包可直接下载；其余平台将自动跳转至 <a href="${GITHUB_RELEASES_URL}">GitHub Releases</a>。`,
    cliTitle: "CLI / 宿主二进制文件",
    checksumsTitle: "校验和与签名",
    allReleasesLabel: "GitHub 全部版本",
    badgeLocal: "自托管源",
    badgeFallback: "GitHub Releases",
    footerWebApp: "网页版",
    footerPrivacy: "隐私",
    footerTelemetry: "遥测",
  },
};

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function renderDownloadItem(
  item: DownloadItem,
  version: string | null,
  availableFiles: ReadonlySet<string> | undefined,
  copy: GetPageCopy,
): string {
  const file = dlFile(item.key, version ?? "0.0.0");
  const showFile = file !== null && (version !== null || item.key.startsWith("host-"));
  const fileTag = showFile ? ` <code>${escapeHtml(file)}</code>` : "";
  if (availableFiles === undefined) {
    return `<li><a href="/dl/${item.key}">${escapeHtml(item.label)}</a>${fileTag}</li>`;
  }
  const local = version !== null && file !== null && availableFiles.has(file);
  const badge = local
    ? `<span class="badge local">${escapeHtml(copy.badgeLocal)}</span>`
    : `<span class="badge fallback">${escapeHtml(copy.badgeFallback)}</span>`;
  return `<li><a href="/dl/${item.key}">${escapeHtml(item.label)}</a>${fileTag} ${badge}</li>`;
}

export function renderGetPage(
  origin: string,
  version: string | null,
  availableFiles?: ReadonlySet<string>,
  locale: GetPageLocale = "en",
): string {
  const copy = COPY[locale];
  const cleanOrigin = origin.replace(/\/+$/, "");
  const shortCmd = `curl -fsSL ${cleanOrigin} | sh`;
  const explicitCmd = `curl -fsSL ${cleanOrigin}/install.sh | sh`;
  const heading = version === null ? copy.headingBase : `${copy.headingBase} v${escapeHtml(version)}`;
  const versionSuffix = version === null ? "" : ` (v${escapeHtml(version)})`;
  const checksumsHref = version === null ? "/dl/SHA256SUMS.txt" : `/v/${escapeHtml(version)}/SHA256SUMS.txt`;
  const sigHref = version === null ? "/host/stable/manifest.json.sig" : `/v/${escapeHtml(version)}/SHA256SUMS.txt.sig`;

  const desktopGroupsHtml = DESKTOP_GROUPS.map(
    (group) =>
      `<div class="group"><h3>${escapeHtml(group.title)}</h3><ul>${group.items
        .map((item) => renderDownloadItem(item, version, availableFiles, copy))
        .join("")}</ul></div>`,
  ).join("");

  const hostRows = HOST_LINKS.map((item) => renderDownloadItem(item, version, availableFiles, copy)).join("");

  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${heading}</title>
<style>
:root{color-scheme:light dark}
body{font:15px/1.6 system-ui,-apple-system,sans-serif;max-width:46rem;margin:2.5rem auto;padding:0 1.25rem;color:#18181b;background:#fafafa}
@media (prefers-color-scheme:dark){body{color:#f4f4f5;background:#0f1115}a{color:#7dd3fc}.card{background:#181b22;border-color:#272b36}.cmd{background:#0b0d12;border-color:#272b36}button{background:#272b36;color:#f4f4f5;border-color:#3b4152}button:hover{background:#323846}.lang-switch{border-color:#3b4152}.muted{color:#a1a1aa}.badge.local{background:#132a1e;color:#86efac;border-color:#1f4d34}.badge.fallback{background:#232732;color:#cbd5e1;border-color:#353b4b}}
a{color:#0369a1;text-decoration:none}a:hover{text-decoration:underline}
header{display:flex;align-items:baseline;justify-content:space-between;gap:1rem;flex-wrap:wrap;margin-bottom:1.5rem}
.header-actions{display:flex;align-items:baseline;gap:.9rem;flex-wrap:wrap}
.lang-switch{font-size:.86rem;padding:.15rem .55rem;border:1px solid #d4d4d8;border-radius:6px}
h1{font-size:1.6rem;margin:0}h2{font-size:1.05rem;margin:0 0 .6rem}h3{font-size:.9rem;margin:.85rem 0 .35rem;color:inherit}
.card{background:#fff;border:1px solid #e4e4e7;border-radius:10px;padding:1.1rem 1.25rem;margin-bottom:1.1rem}
.cmd{display:flex;align-items:center;justify-content:space-between;gap:.75rem;background:#f4f4f5;border:1px solid #e4e4e7;border-radius:8px;padding:.65rem .8rem;margin:.5rem 0;overflow-x:auto}
.cmd code{font:13.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap}
code{font:12.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace}
button{font:inherit;font-size:.82rem;padding:.32rem .7rem;border-radius:6px;border:1px solid #d4d4d8;background:#fff;color:#18181b;cursor:pointer;flex-shrink:0}
button:hover{background:#f4f4f5}
ul{margin:.25rem 0 0;padding-left:1.25rem}li{margin:.35rem 0}
.group:first-of-type h3{margin-top:.5rem}
.badge{display:inline-block;font-size:.72rem;font-weight:500;padding:.08rem .42rem;border-radius:999px;border:1px solid;vertical-align:middle;margin-left:.25rem}
.badge.local{background:#ecfdf5;color:#166534;border-color:#bbf7d0}
.badge.fallback{background:#f4f4f5;color:#52525b;border-color:#e4e4e7}
.muted{color:#52525b;font-size:.9rem;margin:.25rem 0 .65rem}
footer{margin-top:1.75rem;display:flex;gap:1.25rem;flex-wrap:wrap;font-size:.9rem}
</style>
</head>
<body>
<header>
  <h1>${heading}</h1>
  <nav class="header-actions">
    <a href="/">${escapeHtml(copy.openWebApp)} &rarr;</a>
    <a class="lang-switch" href="${copy.switchHref}" hreflang="${copy.switchLang}">${escapeHtml(copy.switchLabel)}</a>
  </nav>
</header>

<section class="card">
  <h2>${escapeHtml(copy.installerTitle)}</h2>
  <p class="muted">${copy.installerSubtitleHtml}</p>
  <div class="cmd">
    <code>${escapeHtml(shortCmd)}</code>
    <button type="button" data-copy="${escapeHtml(shortCmd)}" data-copied="${escapeHtml(copy.copiedLabel)}">${escapeHtml(copy.copyLabel)}</button>
  </div>
  <div class="cmd">
    <code>${escapeHtml(explicitCmd)}</code>
    <button type="button" data-copy="${escapeHtml(explicitCmd)}" data-copied="${escapeHtml(copy.copiedLabel)}">${escapeHtml(copy.copyLabel)}</button>
  </div>
</section>

<section class="card">
  <h2>${escapeHtml(copy.meshTitle)}</h2>
  <p class="muted">${escapeHtml(copy.meshSubtitle)}</p>
  <ul>
    <li>${copy.meshBrowserItemHtml}</li>
    <li>${copy.meshMachineItemHtml}</li>
  </ul>
</section>

<section class="card">
  <h2>${escapeHtml(copy.desktopTitle)}${versionSuffix}</h2>
  <p class="muted">${copy.desktopSubtitleHtml}</p>
  ${desktopGroupsHtml}
</section>

<section class="card">
  <h2>${escapeHtml(copy.cliTitle)}${versionSuffix}</h2>
  <ul>
    ${hostRows}
  </ul>
</section>

<section class="card">
  <h2>${escapeHtml(copy.checksumsTitle)}</h2>
  <ul>
    <li><a href="${checksumsHref}">SHA256SUMS.txt</a></li>
    <li><a href="${sigHref}">SHA256SUMS.txt.sig</a></li>
    <li><a href="/host/stable/manifest.json">host/stable/manifest.json</a></li>
    <li><a href="/core/latest.json">core/latest.json</a></li>
    <li><a href="${GITHUB_RELEASES_URL}">${escapeHtml(copy.allReleasesLabel)}</a></li>
  </ul>
</section>

<footer>
  <a href="/">${escapeHtml(copy.footerWebApp)}</a>
  <a href="/privacy/">${escapeHtml(copy.footerPrivacy)}</a>
  <a href="/telemetry/">${escapeHtml(copy.footerTelemetry)}</a>
</footer>
<script>${COPY_SCRIPT}</script>
</body>
</html>
`;
}
