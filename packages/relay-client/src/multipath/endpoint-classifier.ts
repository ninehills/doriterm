export type DirectEndpointKind = "local" | "tailscale" | "lan" | "public";

export interface DirectCandidate {
  readonly url: string;
  readonly kind: DirectEndpointKind;
  readonly advertised?: boolean;
}

const VIRTUAL_INTERFACE_PATTERN = /^(?:lo\d*|docker|veth|br-|virbr|cni|flannel|kube|podman)/i;

const KIND_PRIORITY: Readonly<Record<DirectEndpointKind, number>> = {
  tailscale: 0,
  lan: 1,
  local: 2,
  public: 3,
};

export function isVirtualInterface(name: string): boolean {
  return VIRTUAL_INTERFACE_PATTERN.test(name.trim());
}

function extractHost(input: string): string {
  const trimmed = input.trim();
  if (trimmed === "") return "";
  if (URL.canParse(trimmed)) {
    return stripBrackets(new URL(trimmed).hostname).toLowerCase();
  }
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(trimmed);
  if (bracketed?.[1] !== undefined) return bracketed[1].toLowerCase();
  const singleColon = trimmed.indexOf(":");
  if (singleColon !== -1 && singleColon === trimmed.lastIndexOf(":")) {
    return trimmed.slice(0, singleColon).toLowerCase();
  }
  return trimmed.toLowerCase();
}

function stripBrackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function parseIpv4(host: string): readonly [number, number, number, number] | undefined {
  const parts = host.split(".");
  if (parts.length !== 4) return undefined;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined;
    const value = Number(part);
    if (value < 0 || value > 255) return undefined;
    octets.push(value);
  }
  return [octets[0] ?? 0, octets[1] ?? 0, octets[2] ?? 0, octets[3] ?? 0];
}

function classifyIpv4(octets: readonly [number, number, number, number]): DirectEndpointKind {
  const [a, b] = octets;
  if (a === 127) return "local";
  if (a === 100 && b >= 64 && b <= 127) return "tailscale";
  if (a === 10) return "lan";
  if (a === 172 && b >= 16 && b <= 31) return "lan";
  if (a === 192 && b === 168) return "lan";
  return "public";
}

function parseIpv6Part(part: string): number[] | undefined {
  if (part === "") return [];
  const groups: number[] = [];
  for (const token of part.split(":")) {
    if (!/^[0-9a-f]{1,4}$/i.test(token)) return undefined;
    groups.push(Number.parseInt(token, 16));
  }
  return groups;
}

function parseIpv6(raw: string): readonly number[] | undefined {
  const zoneIndex = raw.indexOf("%");
  const host = zoneIndex === -1 ? raw : raw.slice(0, zoneIndex);
  if (!host.includes(":")) return undefined;

  let head = host;
  let ipv4Tail: readonly [number, number] | undefined;
  const lastColon = host.lastIndexOf(":");
  const maybeIpv4 = host.slice(lastColon + 1);
  if (maybeIpv4.includes(".")) {
    const v4 = parseIpv4(maybeIpv4);
    if (v4 === undefined) return undefined;
    ipv4Tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
    head = host.slice(0, lastColon);
  }

  const halves = head.split("::");
  if (halves.length > 2) return undefined;

  const left = parseIpv6Part(halves[0] ?? "");
  const right = halves.length === 2 ? parseIpv6Part(halves[1] ?? "") : [];
  if (left === undefined || right === undefined) return undefined;
  const targetGroups = ipv4Tail === undefined ? 8 : 6;
  const missing = targetGroups - left.length - right.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return undefined;

  const zeros = Array.from<number>({ length: Math.max(0, missing) }).fill(0);
  return ipv4Tail === undefined ? [...left, ...zeros, ...right] : [...left, ...zeros, ...right, ...ipv4Tail];
}

function classifyIpv6(groups: readonly number[]): DirectEndpointKind {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) {
    return "local";
  }
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return classifyIpv4([(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff]);
  }
  if (g0 === 0xfd7a && g1 === 0x115c && g2 === 0xa1e0) return "tailscale";
  if ((g0 & 0xfe00) === 0xfc00) return "lan";
  return "public";
}

export function classifyEndpoint(url: string): DirectEndpointKind {
  const host = extractHost(url);
  if (host === "") return "public";
  if (host === "localhost" || host.endsWith(".localhost")) return "local";
  if (host.endsWith(".ts.net")) return "tailscale";
  const ipv4 = parseIpv4(host);
  if (ipv4 !== undefined) return classifyIpv4(ipv4);
  const ipv6 = parseIpv6(host);
  if (ipv6 !== undefined) return classifyIpv6(ipv6);
  return "public";
}

function normalizeCandidateUrl(url: string): string {
  const trimmed = url.trim();
  if (trimmed === "") return "";
  return URL.canParse(trimmed) ? new URL(trimmed).toString() : trimmed;
}

export function rankCandidates(candidates: readonly DirectCandidate[]): DirectCandidate[] {
  const byUrl = new Map<string, { candidate: DirectCandidate; index: number }>();
  for (let index = 0; index < candidates.length; index += 1) {
    const raw = candidates[index];
    if (raw === undefined) continue;
    const url = normalizeCandidateUrl(raw.url);
    if (url === "") continue;
    const existing = byUrl.get(url);
    if (existing === undefined) {
      byUrl.set(url, { candidate: { ...raw, url }, index });
      continue;
    }
    if (raw.advertised === true && existing.candidate.advertised !== true) {
      byUrl.set(url, { candidate: { ...existing.candidate, advertised: true }, index: existing.index });
    }
  }
  return [...byUrl.values()]
    .toSorted((a, b) => {
      const aAdv = a.candidate.advertised === true ? 0 : 1;
      const bAdv = b.candidate.advertised === true ? 0 : 1;
      if (aAdv !== bAdv) return aAdv - bAdv;
      const kindDiff = KIND_PRIORITY[a.candidate.kind] - KIND_PRIORITY[b.candidate.kind];
      if (kindDiff !== 0) return kindDiff;
      return a.index - b.index;
    })
    .map((entry) => entry.candidate);
}
