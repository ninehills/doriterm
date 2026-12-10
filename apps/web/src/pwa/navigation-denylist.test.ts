import { describe, expect, test } from "bun:test";
import { isDeniedNavigation } from "./navigation-denylist.ts";

describe("SINGLE_DOMAIN_DENYLIST", () => {
  test("bypasses Service Worker cache for /.well-known, /mcp, and all /oauth navigations including /oauth/authorize", () => {
    for (const denied of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-authorization-server",
      "/mcp",
      "/mcp/",
      "/mcp?session=1",
      "/oauth",
      "/oauth/",
      "/oauth?next=1",
      "/oauth/register",
      "/oauth/token",
      "/oauth/revoke",
      "/oauth/devices",
      "/oauth/devices/dev-1/revoke",
      "/oauth/authorize",
      "/oauth/authorize?response_type=code&client_id=abc",
      "/oauth/authorize/info?client_id=abc",
      "/oauth/authorize/dial",
      "/oauth/authorize/confirm",
      "/oauth/authorize/status?sessionId=1",
      "/oauth/authorize/deny",
      "/healthz",
      "/v1/info",
      "/install.sh",
    ]) {
      expect(isDeniedNavigation(denied)).toBe(true);
    }
  });

  test("allows regular SPA routes to use the precached index.html shell", () => {
    for (const allowed of ["/", "/settings", "/pair", "/join", "/oauth-other", "/mcp-docs"]) {
      expect(isDeniedNavigation(allowed)).toBe(false);
    }
  });
});
