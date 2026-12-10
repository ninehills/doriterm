/**
 * Paths served directly by the origin instead of falling back to the SPA shell.
 * Workbox tests NavigationRoute denylist patterns against `url.pathname + url.search`,
 * so every pattern anchors at `^` and bounds the segment before `/`, `?`, or end-of-string.
 * All `/oauth/*` navigations (including `/oauth/authorize`) bypass the Service Worker cache so
 * the browser always fetches the latest `index.html` and origin headers (e.g. `COOP: unsafe-none`).
 */
export const SINGLE_DOMAIN_DENYLIST: readonly RegExp[] = [
  /^\/(v1|dl|v|desktop|host|core|stats|privacy|telemetry|docs|get|healthz|storage-mark|install\.sh|beta)(\/|\?|$)/,
  /^\/\.well-known(\/|\?|$)/,
  /^\/mcp(\/|\?|$)/,
  /^\/oauth(\/|\?|$)/,
];

/** Whether Workbox's NavigationRoute skips `pathnameAndSearch` and lets the network handle it. */
export const isDeniedNavigation = (pathnameAndSearch: string): boolean =>
  SINGLE_DOMAIN_DENYLIST.some((pattern) => pattern.test(pathnameAndSearch));
