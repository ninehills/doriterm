import { fitLanUrls } from "@doriface/crypto";
import {
  classifyEndpoint,
  type DirectCandidate,
  type DirectEndpointKind,
  isVirtualInterface,
  rankCandidates,
} from "@doriface/relay-client";
import { networkInterfaces } from "node:os";
import { formatHost, type ListenAddress } from "./listen.ts";

export type { DirectCandidate, DirectEndpointKind };

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const LAN_URL_LITERAL = /^ws:\/\/(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9A-Fa-f:.]+\]):(\d{1,5})\/v1\/e2ee$/;

const isIpv4 = (hostname: string): boolean =>
  IPV4.test(hostname) && hostname.split(".").every((octet) => Number(octet) <= 255);

function canonicalIpv6(hostname: string): string | undefined {
  const bare = hostname.replace(/^\[(.*)\]$/, "$1");
  if (!bare.includes(":") || !URL.canParse(`ws://[${bare}]/`)) return undefined;
  return new URL(`ws://[${bare}]/`).hostname.slice(1, -1);
}

const isLinkLocal = (ipv6: string): boolean => /^fe[89ab]/i.test(ipv6);

export interface InterfaceAddress {
  readonly name?: string | undefined;
  readonly address: string;
  readonly family: "IPv4" | "IPv6";
  readonly internal: boolean;
}

export const systemAddresses = (): readonly InterfaceAddress[] => {
  const out: InterfaceAddress[] = [];
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    if (entries === undefined) continue;
    for (const entry of entries) {
      out.push({ name, address: entry.address, family: entry.family, internal: entry.internal });
    }
  }
  return out;
};

function wildcardHosts(addresses: readonly InterfaceAddress[], families: readonly string[]): string[] {
  const usable = addresses.filter(
    (entry) =>
      !entry.internal && (entry.name === undefined || !isVirtualInterface(entry.name)) && !isLinkLocal(entry.address),
  );
  return families.flatMap((family) => usable.filter((entry) => entry.family === family).map((entry) => entry.address));
}

function dialableHosts(hostname: string, addresses: readonly InterfaceAddress[]): string[] {
  if (isIpv4(hostname)) return hostname === "0.0.0.0" ? wildcardHosts(addresses, ["IPv4"]) : [hostname];
  const ipv6 = canonicalIpv6(hostname);
  if (ipv6 === undefined || isLinkLocal(ipv6)) return [];
  return ipv6 === "::" ? wildcardHosts(addresses, ["IPv4", "IPv6"]) : [ipv6];
}

export function isMessage2LanUrl(url: string): boolean {
  const match = LAN_URL_LITERAL.exec(url);
  const port = Number(match?.[1]);
  return match !== null && URL.canParse(url) && port >= 1 && port <= 65_535;
}

export function directEndpointsFor(
  bind: ListenAddress | undefined,
  advertiseUrls: readonly string[] = [],
  addresses: readonly InterfaceAddress[] = systemAddresses(),
): readonly DirectCandidate[] {
  const candidates: DirectCandidate[] = [];
  for (const url of advertiseUrls) {
    candidates.push({ url, kind: classifyEndpoint(url), advertised: true });
  }
  if (bind !== undefined) {
    for (const host of dialableHosts(bind.hostname, addresses)) {
      const url = `ws://${formatHost(host)}:${bind.port}/v1/e2ee`;
      candidates.push({ url, kind: classifyEndpoint(url) });
    }
  }
  return rankCandidates(candidates);
}

export function lanUrlsFor(
  hostname: string,
  port: number,
  addresses: readonly InterfaceAddress[] = systemAddresses(),
  advertiseUrls: readonly string[] = [],
): readonly string[] {
  const endpoints = directEndpointsFor({ hostname, port }, advertiseUrls, addresses);
  const literals = endpoints.map((entry) => entry.url).filter(isMessage2LanUrl);
  return fitLanUrls(literals, { recordBatching: true, pq: true });
}
