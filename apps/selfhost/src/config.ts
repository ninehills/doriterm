import { join } from "node:path";
import { parseArgs } from "node:util";
import { parseMcpGatewayConfig, type McpGatewayConfig } from "@doriface/mcp-gateway";
import type { BridgeConfig } from "../../push-bridge/src/bridge.ts";
import { configOf as parsePushBridgeConfig } from "../../push-bridge/src/worker.ts";

export interface SelfhostConfig {
  readonly host: string;
  readonly port: number;
  readonly origin: string;
  readonly dataDir: string;
  readonly releasesDir: string;
  readonly webDir: string;
  readonly landingDir: string;
  readonly relayDbPath: string;
  readonly telemetryDbPath: string;
  readonly downloadsDbPath: string;
  readonly statsToken: string | undefined;
  readonly pushBridge: BridgeConfig | undefined;
  readonly mcpGateway: McpGatewayConfig | undefined;
  readonly trustCfIp: boolean;
  readonly relayEnv: Record<string, string | undefined>;
}

const DEFAULT_HOST = "0.0.0.0";
const DEFAULT_PORT = 8092;
const DEFAULT_ORIGIN = "https://dori.ninehills.tech";
const DEFAULT_DATA_DIR = "/opt/dori/data";
const DEFAULT_RELEASES_DIR = "/opt/dori/releases";
const DEFAULT_WEB_DIR = "/opt/dori/www/web";
const DEFAULT_LANDING_DIR = "/opt/dori/www/landing";

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_PORT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`invalid port: ${raw}`);
  }
  return parsed;
}

function normalizeOrigin(raw: string): string {
  const trimmed = raw.replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+$/.test(trimmed)) {
    throw new Error(`invalid origin: ${raw}`);
  }
  return trimmed;
}

function resolvePushConfig(env: Readonly<Record<string, string | undefined>>): BridgeConfig | undefined {
  const parsed = parsePushBridgeConfig({
    ...(env["APNS_TEAM_ID"] === undefined ? {} : { APNS_TEAM_ID: env["APNS_TEAM_ID"] }),
    ...(env["APNS_KEY_ID"] === undefined ? {} : { APNS_KEY_ID: env["APNS_KEY_ID"] }),
    ...(env["APNS_PRIVATE_KEY"] === undefined ? {} : { APNS_PRIVATE_KEY: env["APNS_PRIVATE_KEY"] }),
    ...(env["APNS_TOPIC"] === undefined ? {} : { APNS_TOPIC: env["APNS_TOPIC"] }),
    ...(env["FCM_SERVICE_ACCOUNT"] === undefined ? {} : { FCM_SERVICE_ACCOUNT: env["FCM_SERVICE_ACCOUNT"] }),
  });
  return parsed.apns !== undefined || parsed.fcm !== undefined ? parsed : undefined;
}

/** Single entry-layer configuration parser; core modules never read `process.env` directly. */
export function parseSelfhostConfig(
  env: Readonly<Record<string, string | undefined>>,
  argv: readonly string[] = [],
): SelfhostConfig {
  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    allowPositionals: false,
    options: {
      host: { type: "string" },
      port: { type: "string" },
      origin: { type: "string" },
      "data-dir": { type: "string" },
      "releases-dir": { type: "string" },
      "web-dir": { type: "string" },
      "landing-dir": { type: "string" },
      "stats-token": { type: "string" },
    },
  });

  const host = nonEmpty(values.host) ?? nonEmpty(env["SELFHOST_HOST"]) ?? DEFAULT_HOST;
  const port = parsePort(nonEmpty(values.port) ?? nonEmpty(env["SELFHOST_PORT"]) ?? nonEmpty(env["PORT"]));
  const origin = normalizeOrigin(
    nonEmpty(values.origin) ?? nonEmpty(env["SELFHOST_ORIGIN"]) ?? nonEmpty(env["DORIFACE_ORIGIN"]) ?? DEFAULT_ORIGIN,
  );
  const dataDir = nonEmpty(values["data-dir"]) ?? nonEmpty(env["SELFHOST_DATA_DIR"]) ?? DEFAULT_DATA_DIR;
  const releasesDir =
    nonEmpty(values["releases-dir"]) ?? nonEmpty(env["SELFHOST_RELEASES_DIR"]) ?? DEFAULT_RELEASES_DIR;
  const webDir = nonEmpty(values["web-dir"]) ?? nonEmpty(env["SELFHOST_WEB_DIR"]) ?? DEFAULT_WEB_DIR;
  const landingDir = nonEmpty(values["landing-dir"]) ?? nonEmpty(env["SELFHOST_LANDING_DIR"]) ?? DEFAULT_LANDING_DIR;
  const statsToken = nonEmpty(values["stats-token"]) ?? nonEmpty(env["STATS_TOKEN"]);
  const trustCfIp = nonEmpty(env["SELFHOST_TRUST_CF_IP"]) !== "0";
  const mcpGateway = parseMcpGatewayConfig(env, {
    origin,
    dataDir,
    localRelayUrl: `http://127.0.0.1:${port}`,
  });

  return {
    host,
    port,
    origin,
    dataDir,
    releasesDir,
    webDir,
    landingDir,
    relayDbPath: nonEmpty(env["RELAY_DB_PATH"]) ?? join(dataDir, "relay.sqlite"),
    telemetryDbPath: nonEmpty(env["TELEMETRY_DB_PATH"]) ?? join(dataDir, "telemetry.sqlite"),
    downloadsDbPath: nonEmpty(env["DOWNLOADS_DB_PATH"]) ?? join(dataDir, "downloads.sqlite"),
    statsToken,
    pushBridge: resolvePushConfig(env),
    mcpGateway,
    trustCfIp,
    relayEnv: { ...env },
  };
}
