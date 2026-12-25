import type { Context, Next } from "hono";

/** The hosted web app's origins; only builds before the direct path was switched off dial the host from a page. */
export const HOSTED_WEB_ORIGINS: ReadonlySet<string> = new Set(["https://dori.ninehills.tech"]);

/** The desktop app's page origin (apps/desktop/src/config/origin.ts APP_ORIGIN). */
export const DESKTOP_APP_ORIGIN = "app://doriface";

const unbracket = (hostname: string): string => hostname.replace(/^\[(.*)\]$/, "$1");

/** The hostname part of a Host header: "[::1]:7766" -> "::1", "Example:80" -> "example". Undefined when unparsable. */
export function hostnameOf(header: string | undefined): string | undefined {
  if (header === undefined || header === "") return undefined;
  const url = URL.parse(`http://${header}`);
  // A Host header is host[:port] only: userinfo, a path, a query or a fragment means it is not one.
  if (url === null || url.username !== "" || url.password !== "" || url.pathname !== "/" || url.search !== "") {
    return undefined;
  }
  if (url.hash !== "" || header.includes("#")) return undefined;
  return unbracket(url.hostname.toLowerCase());
}

const isIpLiteral = (hostname: string): boolean =>
  /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || (hostname.includes(":") && URL.canParse(`http://[${hostname}]/`));

const isLoopbackName = (hostname: string): boolean =>
  hostname === "localhost" || hostname === "::1" || /^127(\.\d{1,3}){3}$/.test(hostname);

/** Whether a Host names this machine: an IP literal, localhost, or one of this machine's own names. */
export function hostAllowed(header: string | undefined, names: ReadonlySet<string>): boolean {
  const hostname = hostnameOf(header);
  return hostname !== undefined && (isIpLiteral(hostname) || hostname === "localhost" || names.has(hostname));
}

/** No Origin = not a browser. A browser origin must be the desktop app, a loopback dev page, or a hosted web origin. */
export function originAllowed(header: string | undefined): boolean {
  if (header === undefined || header === "") return true;
  const url = URL.parse(header);
  if (url === null) return false;
  if (url.protocol === "app:") return `${url.protocol}//${url.host.toLowerCase()}` === DESKTOP_APP_ORIGIN;
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return isLoopbackName(unbracket(url.hostname)) || HOSTED_WEB_ORIGINS.has(url.origin);
}

/** This machine's own names: the configured bind names plus os.hostname() and its short and mDNS forms. */
export function ownHostNames(binds: readonly string[], machine: string): ReadonlySet<string> {
  const names = new Set<string>();
  for (const bind of binds) {
    const name = unbracket(bind.toLowerCase());
    if (name !== "" && !isIpLiteral(name)) names.add(name);
  }
  const full = machine.toLowerCase();
  const short = full.split(".")[0] ?? "";
  for (const name of [full, short, short === "" ? "" : `${short}.local`]) if (name !== "") names.add(name);
  return names;
}

/** Answers 403 `refused host` to a token-free read whose Host names another machine. */
export const hostGate =
  (names: ReadonlySet<string>) =>
  async (c: Context, next: Next): Promise<Response | undefined> => {
    if (!hostAllowed(c.req.header("host"), names)) return c.text("refused host", 403);
    await next();
    return undefined;
  };
