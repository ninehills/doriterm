/**
 * Whether a CSP source list admits a URL, for the directive checks the policy tests make: scheme sources (`wss:`),
 * host sources with an optional `*.` subdomain wildcard and an optional port or `*`. A scheme also admits its secure
 * form (http to https, ws to wss), as CSP does. `'self'` and keyword sources admit nothing here.
 */
export function cspAdmits(sources: readonly string[], target: string): boolean {
  const url = new URL(target);
  const scheme = url.protocol.slice(0, -1);
  const schemeFits = (source: string) =>
    source === scheme || (source === "http" && scheme === "https") || (source === "ws" && scheme === "wss");
  return sources.some((source) => {
    if (source.startsWith("'")) return false;
    const bare = /^([a-z][a-z0-9+.-]*):$/.exec(source);
    if (bare !== null) return schemeFits(bare[1] ?? "");
    const host = /^([a-z][a-z0-9+.-]*):\/\/(\*\.)?([^:/]+)(?::(\d+|\*))?$/.exec(source);
    if (host === null) return false;
    const [, sourceScheme = "", wildcard, name = "", port] = host;
    if (!schemeFits(sourceScheme)) return false;
    if (wildcard === undefined ? url.hostname !== name : !url.hostname.endsWith(`.${name}`)) return false;
    return port === "*" || (port === undefined ? url.port === "" : url.port === port);
  });
}
