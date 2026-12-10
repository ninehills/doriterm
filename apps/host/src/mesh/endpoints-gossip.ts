import type { Unsubscribe } from "@doriface/crypto";
import {
  classifyEndpoint,
  type DirectCandidate,
  type DirectEndpointKind,
  rankCandidates,
} from "@doriface/relay-client";
import { type LineLink, MAX_LINE_BYTES } from "./lines.ts";

export const ENDPOINTS_VERSION = 1;
export const MAX_GOSSIP_ENDPOINTS = 16;
const MAX_URL_LENGTH = 512;

const ENDPOINT_KINDS = new Set<string>(["local", "tailscale", "lan", "public"]);

export interface GossipEndpoint {
  readonly url: string;
  readonly kind: DirectEndpointKind;
}

const encoder = new TextEncoder();

function isValidEndpointUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_URL_LENGTH || !URL.canParse(value)) {
    return false;
  }
  const parsed = new URL(value);
  return (
    (parsed.protocol === "ws:" || parsed.protocol === "wss:") &&
    parsed.pathname === "/v1/e2ee" &&
    parsed.search === "" &&
    parsed.hash === "" &&
    parsed.username === "" &&
    parsed.password === ""
  );
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function encodeEndpointsLine(endpoints: readonly GossipEndpoint[]): Uint8Array {
  const bounded = endpoints.slice(0, MAX_GOSSIP_ENDPOINTS).map(({ url, kind }) => ({ url, kind }));
  return encoder.encode(`${JSON.stringify({ t: "endpoints", v: ENDPOINTS_VERSION, endpoints: bounded })}\n`);
}

export function parseEndpointsLine(raw: string): readonly GossipEndpoint[] | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isObject(value) || value["t"] !== "endpoints" || value["v"] !== ENDPOINTS_VERSION) return undefined;
  const list = value["endpoints"];
  if (!Array.isArray(list)) return undefined;
  const parsed: GossipEndpoint[] = [];
  for (const item of list.slice(0, MAX_GOSSIP_ENDPOINTS)) {
    if (!isObject(item)) continue;
    const url = item["url"];
    const kind = item["kind"];
    if (!isValidEndpointUrl(url) || typeof kind !== "string" || !ENDPOINT_KINDS.has(kind)) continue;
    parsed.push({ url, kind: kind as DirectEndpointKind });
  }
  return parsed;
}

/**
 * Taps incoming LF-delimited JSON lines for transient `endpoints` control messages while forwarding the untouched byte
 * stream to `MeshLines` (which skips unknown line types for forward compatibility).
 */
export function tapEndpointsLink(
  link: LineLink,
  onEndpoints: (endpoints: readonly GossipEndpoint[]) => void,
): LineLink {
  return {
    send: (bytes) => link.send(bytes),
    onClose: (listener) => link.onClose(listener),
    close: (code, reason) => link.close(code, reason),
    onData: (listener) => {
      const decoder = new TextDecoder();
      let buffer = "";
      return link.onData((bytes) => {
        listener(bytes);
        buffer += decoder.decode(bytes, { stream: true });
        let start = 0;
        for (let end = buffer.indexOf("\n"); end !== -1; end = buffer.indexOf("\n", start)) {
          const raw = buffer.slice(start, end);
          start = end + 1;
          if (raw.includes('"endpoints"')) {
            const parsed = parseEndpointsLine(raw);
            if (parsed !== undefined) onEndpoints(parsed);
          }
        }
        buffer = buffer.slice(start);
        if (buffer.length > MAX_LINE_BYTES) buffer = "";
      });
    },
  };
}

export type EndpointChangeListener = (candidates: readonly DirectCandidate[]) => void;

/** Purely in-memory per-peer direct candidate table (never persisted to mesh.json). */
export class PeerEndpointBook {
  readonly #peers = new Map<string, readonly DirectCandidate[]>();
  readonly #listeners = new Map<string, Set<EndpointChangeListener>>();

  candidatesOf(peer: string): readonly DirectCandidate[] {
    return this.#peers.get(peer) ?? [];
  }

  setFromGossip(peer: string, endpoints: readonly GossipEndpoint[]): void {
    const next = rankCandidates(endpoints.map(({ url, kind }) => ({ url, kind })));
    this.#update(peer, next);
  }

  mergeHandshake(peer: string, lanUrls: readonly string[]): void {
    if (lanUrls.length === 0) return;
    const existing = this.#peers.get(peer) ?? [];
    const incoming: DirectCandidate[] = lanUrls
      .filter(isValidEndpointUrl)
      .map((url) => ({ url, kind: classifyEndpoint(url) }));
    if (incoming.length === 0) return;
    this.#update(peer, rankCandidates([...existing, ...incoming]));
  }

  subscribe(peer: string, listener: EndpointChangeListener): Unsubscribe {
    const set = this.#listeners.get(peer) ?? new Set<EndpointChangeListener>();
    set.add(listener);
    this.#listeners.set(peer, set);
    return () => {
      set.delete(listener);
      if (set.size === 0 && this.#listeners.get(peer) === set) this.#listeners.delete(peer);
    };
  }

  #update(peer: string, next: readonly DirectCandidate[]): void {
    const prev = this.#peers.get(peer) ?? [];
    if (sameEndpoints(prev, next)) return;
    if (next.length === 0) this.#peers.delete(peer);
    else this.#peers.set(peer, next);
    const listeners = this.#listeners.get(peer);
    if (listeners === undefined) return;
    for (const listener of listeners) listener(next);
  }
}

export function sameEndpoints(a: readonly { readonly url: string }[], b: readonly { readonly url: string }[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry.url === b[index]?.url);
}
