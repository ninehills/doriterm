#!/usr/bin/env bun
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  parseReleaseSecret,
  releasePublicKey,
  signRelease,
  verifyRelease,
} from "../../../packages/crypto/src/release.ts";
import { isDesktopFeed } from "../../get/src/feeds.ts";
import { type Channel, classify, isChannel, isReleaseFile, isVersion } from "../../get/src/names.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

const HOST_COMPILE_TARGETS = {
  "linux-x64": "bun-linux-x64",
  "linux-arm64": "bun-linux-arm64",
  "mac-x64": "bun-darwin-x64",
  "mac-arm64": "bun-darwin-arm64",
} as const;

type HostTarget = keyof typeof HOST_COMPILE_TARGETS;

const CORE_ARCHIVE_TARGETS = [
  { target: "linux-x86_64", ext: "tar.gz" },
  { target: "linux-aarch64", ext: "tar.gz" },
  { target: "macos-x86_64", ext: "tar.gz" },
  { target: "macos-aarch64", ext: "tar.gz" },
  { target: "windows-x86_64", ext: "zip" },
] as const;

function isHostTarget(value: string): value is HostTarget {
  return Object.hasOwn(HOST_COMPILE_TARGETS, value);
}

function defaultHostTarget(): HostTarget {
  const os = process.platform === "darwin" ? "mac" : "linux";
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  return `${os}-${arch}`;
}

function nativeCoreTarget(): string {
  const cpu = process.arch === "arm64" ? "aarch64" : "x86_64";
  if (process.platform === "darwin") return `macos-${cpu}`;
  return `linux-${cpu}`;
}

function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sha256File(path: string): { readonly sha256: string; readonly size: number } {
  const bytes = readFileSync(path);
  return { sha256: sha256Bytes(bytes), size: bytes.byteLength };
}

function runSyncOrThrow(
  cmd: readonly string[],
  options: { cwd?: string; env?: Record<string, string | undefined> } = {},
): string {
  const proc = Bun.spawnSync([...cmd], {
    cwd: options.cwd ?? REPO_ROOT,
    env: options.env ?? process.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = proc.stdout.toString();
  const stderr = proc.stderr.toString();
  if (proc.exitCode !== 0) {
    throw new Error(`command failed (${proc.exitCode}): ${cmd.join(" ")}\n${stderr || stdout}`);
  }
  return stdout;
}

export function stampInstallScript(template: string, version: string, origin: string): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  return template
    .replaceAll("__DORIFACE_RELEASE__", `v${version}`)
    .replace(/DORIFACE_GET_ORIGIN:-https?:\/\/[^}]+/g, `DORIFACE_GET_ORIGIN:-${cleanOrigin}`);
}

export interface StageDesktopInput {
  readonly desktopDir: string;
  readonly versionDir: string;
  readonly version: string;
}

export function stageDesktopArtifacts(input: StageDesktopInput): readonly string[] {
  if (!existsSync(input.desktopDir)) {
    throw new Error(`desktop artifacts directory not found: ${input.desktopDir}`);
  }
  mkdirSync(input.versionDir, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(input.desktopDir).toSorted()) {
    if (!isReleaseFile(name)) continue;
    const isDesktop = isDesktopFeed(name) || classify(input.version, name)?.kind === "desktop";
    if (!isDesktop) continue;
    const src = join(input.desktopDir, name);
    if (!statSync(src).isFile()) continue;
    copyFileSync(src, join(input.versionDir, name));
    copied.push(name);
  }
  return copied;
}

export interface SignReleaseInput {
  readonly releasesRoot: string;
  readonly version: string;
  readonly channel: Channel;
  readonly origin: string;
  readonly secretKey: Uint8Array;
  readonly publishedAt?: string | undefined;
}

export interface SignedReleaseSummary {
  readonly version: string;
  readonly channel: Channel;
  readonly publicKey: string;
  readonly files: readonly string[];
  readonly hostTargets: readonly string[];
}

const SKIP_PRECOMPRESS_EXT = /\.(?:gz|tgz|zip|dmg|deb|exe|AppImage|blockmap|txt|sig|ya?ml|json|sh)$/i;

export function shouldPrecompressReleaseFile(name: string): boolean {
  return !SKIP_PRECOMPRESS_EXT.test(name);
}

export function writeSignedReleaseArtifacts(input: SignReleaseInput): SignedReleaseSummary {
  const cleanOrigin = input.origin.replace(/\/+$/, "");
  const versionDir = join(input.releasesRoot, "releases", `v${input.version}`);
  const channelsDir = join(input.releasesRoot, "channels");
  mkdirSync(versionDir, { recursive: true });
  mkdirSync(channelsDir, { recursive: true });

  const excluded = new Set(["SHA256SUMS.txt", "SHA256SUMS.txt.sig", ".complete", ".yanked"]);
  const names = readdirSync(versionDir)
    .filter((name) => !excluded.has(name) && !name.endsWith(".gz") && statSync(join(versionDir, name)).isFile())
    .toSorted();

  const fileRecords: Record<string, { readonly sha256: string; readonly size: number }> = {};
  const sumLines: string[] = [];
  for (const name of names) {
    const filePath = join(versionDir, name);
    const bytes = readFileSync(filePath);
    const info = { sha256: sha256Bytes(bytes), size: bytes.byteLength };
    fileRecords[name] = info;
    sumLines.push(`${info.sha256}  ${name}`);
    if (shouldPrecompressReleaseFile(name)) {
      writeFileSync(`${filePath}.gz`, gzipSync(bytes, { level: 6 }));
    }
  }

  const sumsText = `${sumLines.join("\n")}\n`;
  const sumsBytes = new TextEncoder().encode(sumsText);
  const publicKey = releasePublicKey(input.secretKey);
  const sumsSig = signRelease(sumsBytes, input.secretKey);
  if (!verifyRelease(sumsBytes, sumsSig, [publicKey])) {
    throw new Error("SHA256SUMS.txt signature self-check failed");
  }

  writeFileSync(join(versionDir, "SHA256SUMS.txt"), sumsBytes);
  writeFileSync(join(versionDir, "SHA256SUMS.txt.sig"), sumsSig);

  const sumsInfo = { sha256: sha256Bytes(sumsBytes), size: sumsBytes.byteLength };
  const sigBytes = new TextEncoder().encode(sumsSig);
  const sigInfo = { sha256: sha256Bytes(sigBytes), size: sigBytes.byteLength };
  fileRecords["SHA256SUMS.txt"] = sumsInfo;
  fileRecords["SHA256SUMS.txt.sig"] = sigInfo;

  const publishedAt = input.publishedAt ?? new Date().toISOString();
  const completeRecord = {
    version: input.version,
    files: fileRecords,
    mirroredAt: publishedAt,
    runId: `selfhost-${Date.now()}`,
  };
  writeFileSync(join(versionDir, ".complete"), `${JSON.stringify(completeRecord, null, 2)}\n`);

  const pointer = {
    version: input.version,
    rollout: 100,
    publishedAt,
  };
  writeFileSync(join(channelsDir, `${input.channel}.json`), `${JSON.stringify(pointer, null, 2)}\n`);

  const targets: Record<string, { readonly url: string; readonly sha256: string; readonly size: number }> = {};
  for (const target of Object.keys(HOST_COMPILE_TARGETS)) {
    const file = `doriface-host-${target}`;
    const entry = fileRecords[file];
    if (entry === undefined) continue;
    targets[target] = {
      url: `${cleanOrigin}/host/${input.channel}/${input.version}/${file}`,
      sha256: entry.sha256,
      size: entry.size,
    };
  }

  const hostManifest = {
    version: input.version,
    channel: input.channel,
    rollout: 100,
    targets,
  };
  const manifestBytes = new TextEncoder().encode(`${JSON.stringify(hostManifest, null, 2)}\n`);
  const manifestSig = signRelease(manifestBytes, input.secretKey);
  if (!verifyRelease(manifestBytes, manifestSig, [publicKey])) {
    throw new Error("host manifest signature self-check failed");
  }

  writeFileSync(join(channelsDir, `${input.channel}.host-manifest.json`), manifestBytes);
  writeFileSync(join(channelsDir, `${input.channel}.host-manifest.json.sig`), manifestSig);

  return {
    version: input.version,
    channel: input.channel,
    publicKey,
    files: Object.keys(fileRecords).toSorted(),
    hostTargets: Object.keys(targets),
  };
}

export interface CoreMirrorInput {
  readonly releasesRoot: string;
  readonly origin: string;
  readonly secretKey: Uint8Array;
  readonly hcBin?: string | undefined;
  readonly hcVersion?: string | undefined;
  readonly hcDir?: string | undefined;
}

export interface CoreMirrorSummary {
  readonly version: string;
  readonly targets: readonly string[];
}

function detectHcVersion(hcPath: string): string {
  const output = runSyncOrThrow([hcPath, "--version"]).trim();
  const match = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(output);
  if (match?.[1] === undefined) {
    throw new Error(`could not parse herdr-core version from: ${output}`);
  }
  return match[1];
}

export function packageCoreMirror(input: CoreMirrorInput): CoreMirrorSummary {
  const cleanOrigin = input.origin.replace(/\/+$/, "");
  const publicKey = releasePublicKey(input.secretKey);

  let version = input.hcVersion;
  let resolvedHcBin: string | undefined;
  if (input.hcBin !== undefined && existsSync(input.hcBin)) {
    resolvedHcBin = realpathSync(input.hcBin);
    version ??= detectHcVersion(resolvedHcBin);
  }
  if (version === undefined || !isVersion(version)) {
    throw new Error(`herdr-core version is missing or invalid (${String(version)})`);
  }

  const coreDir = join(input.releasesRoot, "core", `v${version}`);
  mkdirSync(coreDir, { recursive: true });

  const targets: Record<string, { readonly url: string; readonly sha256: string }> = {};

  if (input.hcDir !== undefined && existsSync(input.hcDir)) {
    for (const { target, ext } of CORE_ARCHIVE_TARGETS) {
      const archiveName = `herdr-core-${target}.${ext}`;
      const src = join(input.hcDir, archiveName);
      if (!existsSync(src)) continue;
      const dest = join(coreDir, archiveName);
      copyFileSync(src, dest);
      const { sha256 } = sha256File(dest);
      targets[target] = { url: `${cleanOrigin}/core/${version}/${archiveName}`, sha256 };
    }
  }

  if (resolvedHcBin !== undefined) {
    const target = nativeCoreTarget();
    const archiveName = `herdr-core-${target}.tar.gz`;
    const dest = join(coreDir, archiveName);
    const stage = mkdtempSync(join(tmpdir(), "dori-hc-pack-"));
    try {
      const stagedBin = join(stage, "herdr-core");
      copyFileSync(resolvedHcBin, stagedBin);
      chmodSync(stagedBin, 0o755);
      runSyncOrThrow(["tar", "-czf", dest, "-C", stage, "herdr-core"]);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
    const { sha256 } = sha256File(dest);
    targets[target] = { url: `${cleanOrigin}/core/${version}/${archiveName}`, sha256 };
  }

  if (Object.keys(targets).length === 0) {
    throw new Error("no herdr-core binary or archive directory found to package");
  }

  const manifest = {
    version,
    generation: 1,
    targets,
  };
  const manifestBytes = new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
  const signature = signRelease(manifestBytes, input.secretKey);
  if (!verifyRelease(manifestBytes, signature, [publicKey])) {
    throw new Error("herdr-core manifest signature self-check failed");
  }

  writeFileSync(join(coreDir, "manifest.json"), manifestBytes);
  writeFileSync(join(coreDir, "manifest.json.sig"), signature);
  writeFileSync(join(input.releasesRoot, "core", "latest"), `${JSON.stringify({ version })}\n`);

  return { version, targets: Object.keys(targets).toSorted() };
}

function readDesktopVersion(): string {
  const pkgPath = join(REPO_ROOT, "apps", "desktop", "package.json");
  const parsed: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
  const version = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "version") : undefined;
  if (typeof version !== "string" || !isVersion(version)) {
    throw new Error(`apps/desktop/package.json has invalid version: ${String(version)}`);
  }
  return version;
}

function readSigningKey(keyPath: string): Uint8Array {
  const fromEnv = process.env["RELEASE_SIGNING_KEY"]?.trim();
  if (fromEnv !== undefined && fromEnv !== "") return parseReleaseSecret(fromEnv);
  if (!existsSync(keyPath)) {
    throw new Error(`release signing key not found at ${keyPath} (or set RELEASE_SIGNING_KEY)`);
  }
  return parseReleaseSecret(readFileSync(keyPath, "utf8"));
}

function parseTargets(raw: string | undefined): readonly HostTarget[] {
  if (raw === undefined || raw.trim() === "") return [defaultHostTarget()];
  if (raw.trim() === "all") return Object.keys(HOST_COMPILE_TARGETS).filter(isHostTarget);
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  const invalid = parts.filter((part) => !isHostTarget(part));
  if (invalid.length > 0) {
    throw new Error(`unsupported host target(s): ${invalid.join(", ")}`);
  }
  return parts.filter(isHostTarget);
}

function defaultHcBin(): string | undefined {
  const home = process.env["HOME"] ?? "";
  const candidate = join(home, ".local", "bin", "hc");
  if (home !== "" && existsSync(candidate)) return candidate;
  const which = Bun.which("hc");
  return which ?? undefined;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    strict: true,
    allowPositionals: false,
    options: {
      out: { type: "string", default: "dist/release-bundle" },
      origin: { type: "string", default: "https://dori.ninehills.tech" },
      "signing-key": { type: "string", default: "/opt/dori/keys/release-signing.key" },
      targets: { type: "string" },
      version: { type: "string" },
      channel: { type: "string", default: "stable" },
      "desktop-dir": { type: "string" },
      "hc-bin": { type: "string" },
      "hc-version": { type: "string" },
      "hc-dir": { type: "string" },
      "skip-web": { type: "boolean", default: false },
      "skip-landing": { type: "boolean", default: false },
      "skip-host": { type: "boolean", default: false },
      "skip-core": { type: "boolean", default: false },
    },
  });

  const outDir = resolve(REPO_ROOT, values.out);
  const origin = values.origin.replace(/\/+$/, "");
  const wsOrigin = origin.replace(/^http/i, "ws");
  const version = (values.version ?? readDesktopVersion()).replace(/^v/, "");
  if (!isVersion(version)) throw new Error(`invalid version: ${version}`);
  if (!isChannel(values.channel)) throw new Error(`invalid channel: ${values.channel}`);
  const channel: Channel = values.channel;
  const targets = parseTargets(values.targets);
  const secretKey = readSigningKey(values["signing-key"]);

  const wwwWebDir = join(outDir, "www", "web");
  const wwwLandingDir = join(outDir, "www", "landing");
  const releasesRoot = join(outDir, "releases");
  const versionDir = join(releasesRoot, "releases", `v${version}`);
  mkdirSync(versionDir, { recursive: true });

  if (!values["skip-web"]) {
    console.log(`[1/5] Building apps/web for ${origin}...`);
    const webEnv: Record<string, string | undefined> = {
      ...process.env,
      VITE_DORITERM_ORIGIN: origin,
      VITE_DORITERM_RELAY_URL: wsOrigin,
      VITE_DORITERM_TELEMETRY_ENDPOINT: origin,
      VITE_DORITERM_GET_ORIGIN: origin,
      VITE_DORITERM_PUSH_BRIDGE: origin,
      VITE_SENTRY_DSN: "",
    };
    runSyncOrThrow([process.execPath, "run", "--cwd", "apps/web", "build"], { env: webEnv });
    rmSync(wwwWebDir, { recursive: true, force: true });
    mkdirSync(wwwWebDir, { recursive: true });
    cpSync(join(REPO_ROOT, "apps", "web", "dist"), wwwWebDir, { recursive: true });
  }

  if (!values["skip-landing"]) {
    console.log(`[1/5] Building apps/landing...`);
    runSyncOrThrow([process.execPath, "run", "--cwd", "apps/landing", "build"]);
    rmSync(wwwLandingDir, { recursive: true, force: true });
    mkdirSync(wwwLandingDir, { recursive: true });
    cpSync(join(REPO_ROOT, "apps", "landing", "dist"), wwwLandingDir, { recursive: true });
  }

  if (!values["skip-host"]) {
    console.log(`[2/5] Compiling doriface-host (${targets.join(", ")}) v${version}...`);
    const cliPath = join(REPO_ROOT, "apps", "host", "src", "cli.ts");
    for (const target of targets) {
      const outfile = join(versionDir, `doriface-host-${target}`);
      runSyncOrThrow([
        process.execPath,
        "build",
        "--compile",
        "--no-compile-autoload-dotenv",
        "--no-compile-autoload-bunfig",
        `--target=${HOST_COMPILE_TARGETS[target]}`,
        "--define",
        `DORIFACE_BUILD_VERSION=${JSON.stringify(version)}`,
        cliPath,
        "--outfile",
        outfile,
      ]);
      chmodSync(outfile, 0o755);
    }
  }

  let desktopFiles: readonly string[] = [];
  const desktopDir = values["desktop-dir"] !== undefined ? resolve(REPO_ROOT, values["desktop-dir"]) : undefined;
  if (desktopDir !== undefined) {
    console.log(`[2/5] Staging Desktop artifacts from ${desktopDir}...`);
    desktopFiles = stageDesktopArtifacts({ desktopDir, versionDir, version });
  }

  console.log(`[3/5] Generating stamped install.sh for ${origin} (v${version})...`);
  const installTemplate = readFileSync(join(REPO_ROOT, "apps", "host", "install", "install.sh"), "utf8");
  const stampedInstall = stampInstallScript(installTemplate, version, origin);
  const versionInstallPath = join(versionDir, "install.sh");
  const rootInstallPath = join(releasesRoot, "install.sh");
  writeFileSync(versionInstallPath, stampedInstall);
  writeFileSync(rootInstallPath, stampedInstall);
  chmodSync(versionInstallPath, 0o755);
  chmodSync(rootInstallPath, 0o755);

  console.log(`[4/5] Writing SHA256SUMS.txt, Ed25519 signatures, and host manifest...`);
  const releaseSummary = writeSignedReleaseArtifacts({
    releasesRoot,
    version,
    channel,
    origin,
    secretKey,
  });

  let coreSummary: CoreMirrorSummary | undefined;
  if (!values["skip-core"]) {
    console.log(`[5/5] Packaging and signing herdr-core mirror...`);
    coreSummary = packageCoreMirror({
      releasesRoot,
      origin,
      secretKey,
      hcBin: values["hc-bin"] ?? defaultHcBin(),
      hcVersion: values["hc-version"],
      hcDir: values["hc-dir"],
    });
  }

  console.log(
    JSON.stringify(
      {
        outDir,
        origin,
        release: releaseSummary,
        ...(desktopFiles.length === 0 ? {} : { desktopFiles }),
        ...(coreSummary === undefined ? {} : { core: coreSummary }),
      },
      null,
      2,
    ),
  );
}

if (import.meta.main) {
  await main();
}
