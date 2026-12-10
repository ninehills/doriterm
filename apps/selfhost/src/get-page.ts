import { createHash } from "node:crypto";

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

const HOST_LINKS = [
  { key: "host-linux-x64", label: "Linux x64", file: "doriface-host-linux-x64" },
  { key: "host-linux-arm64", label: "Linux ARM64", file: "doriface-host-linux-arm64" },
  { key: "host-mac-x64", label: "macOS Intel (x64)", file: "doriface-host-mac-x64" },
  { key: "host-mac-arm64", label: "macOS Apple Silicon (ARM64)", file: "doriface-host-mac-arm64" },
] as const;

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function renderGetPage(origin: string, version: string | null): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const shortCmd = `curl -fsSL ${cleanOrigin} | sh`;
  const explicitCmd = `curl -fsSL ${cleanOrigin}/install.sh | sh`;
  const heading = version === null ? "Install Doriterm" : `Install Doriterm v${escapeHtml(version)}`;
  const checksumsHref = version === null ? "/dl/SHA256SUMS.txt" : `/v/${escapeHtml(version)}/SHA256SUMS.txt`;
  const sigHref = version === null ? "/host/stable/manifest.json.sig" : `/v/${escapeHtml(version)}/SHA256SUMS.txt.sig`;

  const hostRows = HOST_LINKS.map(
    (item) => `<li><a href="/dl/${item.key}">${escapeHtml(item.label)}</a> <code>${escapeHtml(item.file)}</code></li>`,
  ).join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${heading}</title>
<style>
:root{color-scheme:light dark}
body{font:15px/1.6 system-ui,-apple-system,sans-serif;max-width:44rem;margin:2.5rem auto;padding:0 1.25rem;color:#18181b;background:#fafafa}
@media (prefers-color-scheme:dark){body{color:#f4f4f5;background:#0f1115}a{color:#7dd3fc}.card{background:#181b22;border-color:#272b36}.cmd{background:#0b0d12;border-color:#272b36}button{background:#272b36;color:#f4f4f5;border-color:#3b4152}button:hover{background:#323846}.muted{color:#a1a1aa}}
a{color:#0369a1;text-decoration:none}a:hover{text-decoration:underline}
header{display:flex;align-items:baseline;justify-content:space-between;gap:1rem;flex-wrap:wrap;margin-bottom:1.5rem}
h1{font-size:1.6rem;margin:0}h2{font-size:1.05rem;margin:0 0 .75rem}
.card{background:#fff;border:1px solid #e4e4e7;border-radius:10px;padding:1.1rem 1.25rem;margin-bottom:1.1rem}
.cmd{display:flex;align-items:center;justify-content:space-between;gap:.75rem;background:#f4f4f5;border:1px solid #e4e4e7;border-radius:8px;padding:.65rem .8rem;margin:.5rem 0;overflow-x:auto}
.cmd code{font:13.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap}
button{font:inherit;font-size:.82rem;padding:.32rem .7rem;border-radius:6px;border:1px solid #d4d4d8;background:#fff;color:#18181b;cursor:pointer;flex-shrink:0}
button:hover{background:#f4f4f5}
ul{margin:.25rem 0 0;padding-left:1.25rem}li{margin:.35rem 0}
.muted{color:#52525b;font-size:.9rem}
footer{margin-top:1.75rem;display:flex;gap:1.25rem;flex-wrap:wrap;font-size:.9rem}
</style>
</head>
<body>
<header>
  <h1>${heading}</h1>
  <a href="/">Open Web App &rarr;</a>
</header>

<section class="card">
  <h2>One-line installer (Linux &amp; macOS)</h2>
  <p class="muted">Downloads <code>doriface-host</code>, verifies its SHA-256 and Ed25519 signature, installs <code>hc</code>, and prints a pairing code.</p>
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
  <h2>Direct host binaries${version === null ? "" : ` (v${escapeHtml(version)})`}</h2>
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
