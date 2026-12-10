import { describe, expect, test } from "bun:test";
import { memoryLinkPair } from "@doriface/crypto/testing";
import { encodeEndpointsLine, parseEndpointsLine, PeerEndpointBook, tapEndpointsLink } from "./endpoints-gossip.ts";
import { MeshLines, SYNC_EXPECTS } from "./lines.ts";
import { sessionAtB } from "./testing/scripted.ts";

describe("mesh transient endpoints gossip", () => {
  test("encodes and parses valid endpoints control lines and rejects malformed ones", () => {
    const encoded = encodeEndpointsLine([
      { url: "ws://100.64.0.5:7767/v1/e2ee", kind: "tailscale" },
      { url: "ws://192.168.1.10:7767/v1/e2ee", kind: "lan" },
      { url: "wss://box.tailnet.ts.net/v1/e2ee", kind: "tailscale" },
    ]);
    const text = new TextDecoder().decode(encoded).trim();
    expect(parseEndpointsLine(text)).toEqual([
      { url: "ws://100.64.0.5:7767/v1/e2ee", kind: "tailscale" },
      { url: "ws://192.168.1.10:7767/v1/e2ee", kind: "lan" },
      { url: "wss://box.tailnet.ts.net/v1/e2ee", kind: "tailscale" },
    ]);
    expect(parseEndpointsLine('{"t":"endpoints","v":2,"endpoints":[]}')).toBeUndefined();
    expect(parseEndpointsLine('{"t":"hello","v":2}')).toBeUndefined();
    expect(
      parseEndpointsLine(
        JSON.stringify({
          t: "endpoints",
          v: 1,
          endpoints: [
            { url: "http://192.168.1.10:7767/v1/e2ee", kind: "lan" },
            { url: "ws://192.168.1.10:7767/wrong", kind: "lan" },
            { url: "ws://192.168.1.10:7767/v1/e2ee", kind: "bogus" },
            { url: "ws://192.168.1.10:7767/v1/e2ee", kind: "lan" },
          ],
        }),
      ),
    ).toEqual([{ url: "ws://192.168.1.10:7767/v1/e2ee", kind: "lan" }]);
  });

  test("tapEndpointsLink delivers endpoints while MeshLines skips unknown line types transparently", async () => {
    const [a, b] = memoryLinkPair(true);
    const seen: unknown[] = [];
    const lines = new MeshLines(
      tapEndpointsLink(a, (endpoints) => seen.push(endpoints)),
      SYNC_EXPECTS,
    );
    b.send(encodeEndpointsLine([{ url: "ws://100.64.0.9:7767/v1/e2ee", kind: "tailscale" }]));
    b.send(new TextEncoder().encode(`${JSON.stringify({ t: "done", mesh: "m1" })}\n`));
    expect(await lines.next()).toEqual({ t: "done", mesh: "m1" });
    expect(seen).toEqual([[{ url: "ws://100.64.0.9:7767/v1/e2ee", kind: "tailscale" }]]);
    a.close();
  });

  test("receiving endpoints on SyncSession never mutates mesh.json", async () => {
    const peerA = sessionAtB();
    const before = peerA.store.read()?.records ?? [];
    peerA.receive({ t: "hello", v: 2, mesh: peerA.meshId, heads: [], n: {} });
    peerA.session.sendEndpoints([{ url: "ws://192.168.1.5:7767/v1/e2ee", kind: "lan" }]);
    peerA.receive({ t: "done", mesh: peerA.meshId });
    await peerA.settled();
    expect(peerA.store.read()?.records ?? []).toEqual(before);
    expect(peerA.closedWith()).toBeUndefined();
  });

  test("PeerEndpointBook ranks candidates, deduplicates and notifies subscribers on changes only", () => {
    const book = new PeerEndpointBook();
    const events: (readonly string[])[] = [];
    const unsub = book.subscribe("peer-1", (list) => events.push(list.map((entry) => entry.url)));

    book.mergeHandshake("peer-1", ["ws://198.51.100.1:7767/v1/e2ee", "ws://192.168.1.2:7767/v1/e2ee"]);
    expect(events).toEqual([["ws://192.168.1.2:7767/v1/e2ee", "ws://198.51.100.1:7767/v1/e2ee"]]);

    book.setFromGossip("peer-1", [
      { url: "ws://192.168.1.2:7767/v1/e2ee", kind: "lan" },
      { url: "ws://100.64.1.5:7767/v1/e2ee", kind: "tailscale" },
    ]);
    expect(events).toHaveLength(2);
    expect(events[1]).toEqual(["ws://100.64.1.5:7767/v1/e2ee", "ws://192.168.1.2:7767/v1/e2ee"]);

    // Duplicate gossip emits no redundant notification.
    book.setFromGossip("peer-1", [
      { url: "ws://100.64.1.5:7767/v1/e2ee", kind: "tailscale" },
      { url: "ws://192.168.1.2:7767/v1/e2ee", kind: "lan" },
    ]);
    expect(events).toHaveLength(2);

    // Empty gossip clears stale candidates.
    book.setFromGossip("peer-1", []);
    expect(book.candidatesOf("peer-1")).toEqual([]);
    expect(events).toHaveLength(3);
    unsub();
  });
});
