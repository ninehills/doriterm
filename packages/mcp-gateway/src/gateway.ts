import type { McpGatewayConfig } from "./config.ts";
import { createHcPool } from "./hc-pool.ts";
import { createMcpTransport } from "./mcp-transport.ts";
import { createAuthorizeController } from "./oauth-authorize.ts";
import { handleWellKnown } from "./oauth-metadata.ts";
import { handleRegister } from "./oauth-register.ts";
import { handleListDevices, handleRevokeDevice, handleRevokeEndpoint, handleTokenEndpoint } from "./oauth-token.ts";
import { createMcpStore } from "./store.ts";

export interface McpGateway {
  handleFetch(request: Request): Promise<Response | undefined>;
  close(): void;
}

export interface CreateMcpGatewayOptions {
  readonly now?: (() => number) | undefined;
}

const DEVICE_REVOKE_PATTERN = /^\/oauth\/devices\/([^/]+)\/revoke$/u;

export function createMcpGateway(config: McpGatewayConfig, options?: CreateMcpGatewayOptions): McpGateway {
  const now = options?.now ?? Date.now;
  const normalizedConfig: McpGatewayConfig = {
    ...config,
    origin: config.origin.replace(/\/+$/, ""),
    localRelayUrl: config.localRelayUrl.replace(/\/+$/, ""),
  };
  const store = createMcpStore(normalizedConfig.dbPath);
  const authorize = createAuthorizeController(normalizedConfig, store, now);
  const pool = createHcPool(normalizedConfig);
  const mcp = createMcpTransport(normalizedConfig, store, pool, now);

  return {
    async handleFetch(request: Request): Promise<Response | undefined> {
      const { pathname } = new URL(request.url);

      const wellKnown = handleWellKnown(request, pathname, normalizedConfig.origin);
      if (wellKnown !== undefined) return wellKnown;

      if (pathname === "/oauth/register") {
        return handleRegister(request, store, normalizedConfig.origin, now);
      }

      const authResponse = await authorize.handleFetch(request, pathname);
      if (authResponse !== undefined) return authResponse;

      if (pathname === "/oauth/token") {
        return handleTokenEndpoint(request, normalizedConfig, store, authorize, now);
      }

      if (pathname === "/oauth/revoke") {
        return handleRevokeEndpoint(request, store, now);
      }

      if (pathname === "/oauth/devices") {
        return handleListDevices(request, normalizedConfig, store);
      }

      const revokeMatch = DEVICE_REVOKE_PATTERN.exec(pathname);
      if (revokeMatch?.[1] !== undefined) {
        return handleRevokeDevice(request, decodeURIComponent(revokeMatch[1]), normalizedConfig, store, pool, now);
      }

      if (pathname === "/mcp" || pathname === "/mcp/") {
        return mcp.handleFetch(request);
      }

      return undefined;
    },
    close(): void {
      mcp.close();
      authorize.close();
      pool.close();
      store.close();
    },
  };
}
