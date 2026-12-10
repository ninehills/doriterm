import { describe, expect, test } from "bun:test";
import { directEndpointsFor, type InterfaceAddress, lanUrlsFor } from "./lan-urls.ts";

const INTERFACES: readonly InterfaceAddress[] = [
  { name: "lo", address: "127.0.0.1", family: "IPv4", internal: true },
  { name: "eth0", address: "2001:db8::7", family: "IPv6", internal: false },
  { name: "eth0", address: "fe80::7", family: "IPv6", internal: false },
  { name: "eth0", address: "192.0.2.7", family: "IPv4", internal: false },
];

describe("lanUrlsFor", () => {
  test("a literal bind advertises itself", () => {
    expect(lanUrlsFor("192.0.2.10", 7766, INTERFACES)).toEqual(["ws://192.0.2.10:7766/v1/e2ee"]);
    expect(lanUrlsFor("2001:db8::1", 7766, INTERFACES)).toEqual(["ws://[2001:db8::1]:7766/v1/e2ee"]);
  });

  test("the IPv4 wildcard advertises the external IPv4 interfaces only", () => {
    expect(lanUrlsFor("0.0.0.0", 7766, INTERFACES)).toEqual(["ws://192.0.2.7:7766/v1/e2ee"]);
  });

  test.each(["::", "::0", "0:0::0", "[::]", "0:0:0:0:0:0:0:0"])(
    "%p is the dual-stack wildcard: external IPv4 then non-link-local IPv6",
    (bind) => {
      expect(lanUrlsFor(bind, 7766, INTERFACES)).toEqual([
        "ws://192.0.2.7:7766/v1/e2ee",
        "ws://[2001:db8::7]:7766/v1/e2ee",
      ]);
    },
  );

  test.each(["fe80::1", "fe80::1%en0", "doriface.local", "999.0.2.10", "192.0.2.256"])(
    "%p advertises nothing",
    (bind) => {
      expect(lanUrlsFor(bind, 7766, INTERFACES)).toEqual([]);
    },
  );

  test("filters virtual container bridge interfaces and ranks advertised > Tailscale > LAN > public", () => {
    const mixed: readonly InterfaceAddress[] = [
      { name: "docker0", address: "172.17.0.1", family: "IPv4", internal: false },
      { name: "veth1234", address: "169.254.1.1", family: "IPv4", internal: false },
      { name: "br-abc", address: "172.18.0.1", family: "IPv4", internal: false },
      { name: "virbr0", address: "192.168.122.1", family: "IPv4", internal: false },
      { name: "cni0", address: "10.244.0.1", family: "IPv4", internal: false },
      { name: "flannel.1", address: "10.244.1.0", family: "IPv4", internal: false },
      { name: "kube-ipvs0", address: "10.96.0.1", family: "IPv4", internal: false },
      { name: "eth0", address: "198.51.100.10", family: "IPv4", internal: false },
      { name: "en0", address: "192.168.1.20", family: "IPv4", internal: false },
      { name: "tailscale0", address: "100.64.10.2", family: "IPv4", internal: false },
      { name: "tailscale0", address: "fd7a:115c:a1e0::2", family: "IPv6", internal: false },
    ];
    expect(
      lanUrlsFor("::", 7767, mixed, ["ws://203.0.113.9:7767/v1/e2ee", "wss://box.tailnet.ts.net/v1/e2ee"]),
    ).toEqual([
      "ws://203.0.113.9:7767/v1/e2ee",
      "ws://100.64.10.2:7767/v1/e2ee",
      "ws://[fd7a:115c:a1e0::2]:7767/v1/e2ee",
      "ws://192.168.1.20:7767/v1/e2ee",
      "ws://198.51.100.10:7767/v1/e2ee",
    ]);
    expect(
      directEndpointsFor({ hostname: "0.0.0.0", port: 7767 }, ["wss://box.tailnet.ts.net/v1/e2ee"], mixed),
    ).toEqual([
      { url: "wss://box.tailnet.ts.net/v1/e2ee", kind: "tailscale", advertised: true },
      { url: "ws://100.64.10.2:7767/v1/e2ee", kind: "tailscale" },
      { url: "ws://192.168.1.20:7767/v1/e2ee", kind: "lan" },
      { url: "ws://198.51.100.10:7767/v1/e2ee", kind: "public" },
    ]);
  });
});
