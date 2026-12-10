function parseIpv4Octets(text: string): readonly [number, number, number, number] | undefined {
  const parts = text.split(".");
  if (parts.length !== 4) return undefined;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return undefined;
    const value = Number(part);
    if (value > 255) return undefined;
    octets.push(value);
  }
  const [a, b, c, d] = octets;
  if (a === undefined || b === undefined || c === undefined || d === undefined) return undefined;
  return [a, b, c, d];
}

function parseHexGroup(part: string): number | undefined {
  if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return undefined;
  return Number.parseInt(part, 16);
}

function parseIpv6Side(side: string, allowIpv4Tail: boolean): number[] | undefined {
  if (side === "") return [];
  const tokens = side.split(":");
  const groups: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? "";
    if (allowIpv4Tail && i === tokens.length - 1 && token.includes(".")) {
      const ipv4 = parseIpv4Octets(token);
      if (ipv4 === undefined) return undefined;
      groups.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
      continue;
    }
    const group = parseHexGroup(token);
    if (group === undefined) return undefined;
    groups.push(group);
  }
  return groups;
}

function parseIpv6Groups(raw: string): readonly number[] | undefined {
  const withoutZone = raw.split("%")[0] ?? raw;
  const halves = withoutZone.split("::");
  if (halves.length > 2) return undefined;

  if (halves.length === 1) {
    const groups = parseIpv6Side(halves[0] ?? "", true);
    return groups !== undefined && groups.length === 8 ? groups : undefined;
  }

  const left = parseIpv6Side(halves[0] ?? "", false);
  const right = parseIpv6Side(halves[1] ?? "", true);
  if (left === undefined || right === undefined) return undefined;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return undefined;
  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

/**
 * Normalizes `cf-connecting-ip` per transport contract: IPv4 verbatim, IPv4-mapped IPv6 (`::ffff:a.b.c.d`) as IPv4,
 * IPv6 to its canonical `/64` prefix, unparseable values verbatim, and missing headers to `"unknown"`.
 */
export function sourceKeyOf(header: string | null | undefined): string {
  const trimmed = header?.trim();
  if (trimmed === undefined || trimmed === "") return "unknown";

  const ipv4 = parseIpv4Octets(trimmed);
  if (ipv4 !== undefined) return `${ipv4[0]}.${ipv4[1]}.${ipv4[2]}.${ipv4[3]}`;

  const unwrapped = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  const ipv6 = parseIpv6Groups(unwrapped);
  if (ipv6 === undefined) return trimmed;

  const isIpv4Mapped =
    ipv6[0] === 0 && ipv6[1] === 0 && ipv6[2] === 0 && ipv6[3] === 0 && ipv6[4] === 0 && ipv6[5] === 0xffff;
  if (isIpv4Mapped) {
    const hi = ipv6[6] ?? 0;
    const lo = ipv6[7] ?? 0;
    return `${(hi >>> 8) & 0xff}.${hi & 0xff}.${(lo >>> 8) & 0xff}.${lo & 0xff}`;
  }

  const prefix = ipv6
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":");
  return `${prefix}::/64`;
}
