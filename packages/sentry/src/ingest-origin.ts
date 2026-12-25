/** One domain name: dot-separated labels of letters, digits and inner hyphens, never a wildcard or other CSP syntax. */
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;

/**
 * The origin a DSN's reports go to: https and the DSN's host[:port]. Throws on anything that is not an https DSN whose
 * host is one plain domain name, so a policy built from it admits that one origin and nothing wider.
 */
export function ingestOrigin(dsn: string): string {
  const url = URL.parse(dsn);
  if (url === null || url.protocol !== "https:" || !DOMAIN.test(url.hostname))
    throw new Error("a Sentry DSN must be an https URL on one domain name");
  return `https://${url.host}`;
}
