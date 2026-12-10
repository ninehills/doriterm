import { join } from "node:path";

export interface McpGatewayConfig {
  readonly origin: string;
  readonly dbPath: string;
  readonly localRelayUrl: string;
  readonly accessTokenTtlSec: number;
  readonly refreshTokenTtlSec: number;
  readonly authCodeTtlSec: number;
  readonly sseKeepaliveMs: number;
  readonly jsonTimeoutCapSec: number;
  readonly checkOnlineHost?: ((hostId: string) => boolean) | undefined;
}

export interface McpGatewayDefaults {
  readonly origin: string;
  readonly dataDir: string;
  readonly localRelayUrl: string;
}

const DEFAULT_ACCESS_TOKEN_TTL_SEC = 3600;
const DEFAULT_REFRESH_TOKEN_TTL_SEC = 30 * 24 * 3600;
const DEFAULT_AUTH_CODE_TTL_SEC = 120;
const DEFAULT_SSE_KEEPALIVE_MS = 20_000;
const DEFAULT_JSON_TIMEOUT_CAP_SEC = 85;

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`invalid ${name}: ${raw}`);
  }
  return parsed;
}

function normalizeHttpOrigin(raw: string, label: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+$/u.test(trimmed)) {
    throw new Error(`invalid ${label}: ${raw}`);
  }
  return trimmed;
}

export function parseMcpGatewayConfig(
  env: Readonly<Record<string, string | undefined>>,
  defaults: McpGatewayDefaults,
): McpGatewayConfig | undefined {
  const enabled = nonEmpty(env["SELFHOST_MCP_ENABLED"])?.toLowerCase();
  if (enabled !== "1" && enabled !== "true") return undefined;

  return {
    origin: normalizeHttpOrigin(defaults.origin, "origin"),
    dbPath: nonEmpty(env["MCP_DB_PATH"]) ?? join(defaults.dataDir, "mcp.sqlite"),
    localRelayUrl: normalizeHttpOrigin(defaults.localRelayUrl, "localRelayUrl"),
    accessTokenTtlSec: parsePositiveInt(
      nonEmpty(env["MCP_ACCESS_TOKEN_TTL_SEC"]),
      DEFAULT_ACCESS_TOKEN_TTL_SEC,
      "MCP_ACCESS_TOKEN_TTL_SEC",
    ),
    refreshTokenTtlSec: parsePositiveInt(
      nonEmpty(env["MCP_REFRESH_TOKEN_TTL_SEC"]),
      DEFAULT_REFRESH_TOKEN_TTL_SEC,
      "MCP_REFRESH_TOKEN_TTL_SEC",
    ),
    authCodeTtlSec: parsePositiveInt(
      nonEmpty(env["MCP_AUTH_CODE_TTL_SEC"]),
      DEFAULT_AUTH_CODE_TTL_SEC,
      "MCP_AUTH_CODE_TTL_SEC",
    ),
    sseKeepaliveMs: parsePositiveInt(
      nonEmpty(env["MCP_SSE_KEEPALIVE_MS"]),
      DEFAULT_SSE_KEEPALIVE_MS,
      "MCP_SSE_KEEPALIVE_MS",
    ),
    jsonTimeoutCapSec: parsePositiveInt(
      nonEmpty(env["MCP_JSON_TIMEOUT_CAP_SEC"]),
      DEFAULT_JSON_TIMEOUT_CAP_SEC,
      "MCP_JSON_TIMEOUT_CAP_SEC",
    ),
  };
}
