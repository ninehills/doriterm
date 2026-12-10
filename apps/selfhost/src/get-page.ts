import { createHash } from "node:crypto";
import { dlFile, GITHUB_REPOSITORY } from "../../get/src/names.ts";

const COPY_SCRIPT = `document.addEventListener("click",function(e){var b=e.target&&e.target.closest?e.target.closest("[data-copy]"):null;if(!b)return;var t=b.getAttribute("data-copy")||"";if(!navigator.clipboard||!t)return;navigator.clipboard.writeText(t).then(function(){var orig=b.textContent;b.textContent="Copied";setTimeout(function(){b.textContent=orig;},1500);});});`;

const COPY_SCRIPT_HASH = createHash("sha256").update(COPY_SCRIPT).digest("base64");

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

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function renderDownloadItem(
  item: DownloadItem,
  version: string | null,
  availableFiles: ReadonlySet<string> | undefined,
): string {
  const file = dlFile(item.key, version ?? "0.0.0");
  const showFile = file !== null && (version !== null || item.key.startsWith("host-"));
  const fileTag = showFile ? ` <code>${escapeHtml(file)}</code>` : "";
  if (availableFiles === undefined) {
    return `<li><a href="/dl/${item.key}">${escapeHtml(item.label)}</a>${fileTag}</li>`;
  }
  const local = version !== null && file !== null && availableFiles.has(file);
  const badge = local
    ? '<span class="badge local">Self-hosted</span>'
    : '<span class="badge fallback">GitHub Releases</span>';
  return `<li><a href="/dl/${item.key}">${escapeHtml(item.label)}</a>${fileTag} ${badge}</li>`;
}

export function renderGetPage(origin: string, version: string | null, availableFiles?: ReadonlySet<string>): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const shortCmd = `curl -fsSL ${cleanOrigin} | sh`;
  const explicitCmd = `curl -fsSL ${cleanOrigin}/install.sh | sh`;
  const heading = version === null ? "Install Doriterm" : `Install Doriterm v${escapeHtml(version)}`;
  const versionSuffix = version === null ? "" : ` (v${escapeHtml(version)})`;
  const checksumsHref = version === null ? "/dl/SHA256SUMS.txt" : `/v/${escapeHtml(version)}/SHA256SUMS.txt`;
  const sigHref = version === null ? "/host/stable/manifest.json.sig" : `/v/${escapeHtml(version)}/SHA256SUMS.txt.sig`;

  const desktopGroupsHtml = DESKTOP_GROUPS.map(
    (group) =>
      `<div class="group"><h3>${escapeHtml(group.title)}</h3><ul>${group.items
        .map((item) => renderDownloadItem(item, version, availableFiles))
        .join("")}</ul></div>`,
  ).join("");

  const hostRows = HOST_LINKS.map((item) => renderDownloadItem(item, version, availableFiles)).join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${heading}</title>
<style>
:root{color-scheme:light dark}
body{font:15px/1.6 system-ui,-apple-system,sans-serif;max-width:46rem;margin:2.5rem auto;padding:0 1.25rem;color:#18181b;background:#fafafa}
@media (prefers-color-scheme:dark){body{color:#f4f4f5;background:#0f1115}a{color:#7dd3fc}.card{background:#181b22;border-color:#272b36}.cmd{background:#0b0d12;border-color:#272b36}button{background:#272b36;color:#f4f4f5;border-color:#3b4152}button:hover{background:#323846}.muted{color:#a1a1aa}.badge.local{background:#132a1e;color:#86efac;border-color:#1f4d34}.badge.fallback{background:#232732;color:#cbd5e1;border-color:#353b4b}}
a{color:#0369a1;text-decoration:none}a:hover{text-decoration:underline}
header{display:flex;align-items:baseline;justify-content:space-between;gap:1rem;flex-wrap:wrap;margin-bottom:1.5rem}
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
  <a href="/">Open Web App &rarr;</a>
</header>

<section class="card">
  <h2>One-line CLI installer (Linux &amp; macOS)</h2>
  <p class="muted">Downloads <code>doriface-host</code>, verifies its SHA-256 and Ed25519 signature, installs <code>hc</code>, and starts the host service.</p>
  <div class="cmd">
    <code>${escapeHtml(shortCmd)}</code>
    <button type="button" data-copy="${escapeHtml(shortCmd)}">Copy</button>
  </div>
  <div class="cmd">
    <code>${escapeHtml(explicitCmd)}</code>
    <button type="button" data-copy="${escapeHtml(explicitCmd)}">Copy</button>
  </div>
</section>

<section class="card">
  <h2>Join an existing mesh</h2>
  <p class="muted">Already running Doriterm on another machine? Join the mesh instead of single-host pairing:</p>
  <ul>
    <li><strong>Add a browser or phone:</strong> open <strong>Devices &rarr; Connect a device &rarr; Phone or browser</strong> in Desktop (or run <code>doriface-host mesh pair</code> on any member), then open <a href="/">the Web App</a> and paste the invite or scan the QR code.</li>
    <li><strong>Add another computer or server:</strong> run <code>doriface-host mesh pair</code> on an existing member, then run <code>doriface-host mesh join &lt;link or code&gt;</code> on the new machine.</li>
  </ul>
</section>

<section class="card">
  <h2>Desktop App${versionSuffix}</h2>
  <p class="muted">Packages mirrored on this server download directly from here; other platforms redirect to <a href="${GITHUB_RELEASES_URL}">GitHub Releases</a>.</p>
  ${desktopGroupsHtml}
</section>

<section class="card">
  <h2>CLI / Host Binaries${versionSuffix}</h2>
  <ul>
    ${hostRows}
  </ul>
</section>

<section class="card">
  <h2>Checksums &amp; signatures</h2>
  <ul>
    <li><a href="${checksumsHref}">SHA256SUMS.txt</a></li>
    <li><a href="${sigHref}">SHA256SUMS.txt.sig</a></li>
    <li><a href="/host/stable/manifest.json">host/stable/manifest.json</a></li>
    <li><a href="/core/latest.json">core/latest.json</a></li>
    <li><a href="${GITHUB_RELEASES_URL}">All releases on GitHub</a></li>
  </ul>
</section>

<footer>
  <a href="/">Web App</a>
  <a href="/privacy/">Privacy</a>
  <a href="/telemetry/">Telemetry</a>
</footer>
<script>${COPY_SCRIPT}</script>
</body>
</html>
`;
}
