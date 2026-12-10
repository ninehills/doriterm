import { describe, expect, test } from "bun:test";
import { classifyEndpoint, type DirectCandidate, isVirtualInterface, rankCandidates } from "./endpoint-classifier.ts";

describe("classifyEndpoint", () => {
  test("classifies local loopback addresses and localhost", () => {
    expect(classifyEndpoint("ws://127.0.0.1:7766/v1/e2ee")).toBe("local");
    expect(classifyEndpoint("ws://127.255.0.1:7766/v1/e2ee")).toBe("local");
    expect(classifyEndpoint("ws://[::1]:7766/v1/e2ee")).toBe("local");
    expect(classifyEndpoint("ws://[0:0:0:0:0:0:0:1]:7766/v1/e2ee")).toBe("local");
    expect(classifyEndpoint("ws://[::ffff:127.0.0.1]:7766/v1/e2ee")).toBe("local");
    expect(classifyEndpoint("ws://localhost:7766/v1/e2ee")).toBe("local");
    expect(classifyEndpoint("ws://app.localhost:7766/v1/e2ee")).toBe("local");
  });

  test("classifies Tailscale CGNAT IPv4, Tailscale ULA IPv6, and ts.net domains", () => {
    expect(classifyEndpoint("ws://100.64.0.1:7766/v1/e2ee")).toBe("tailscale");
    expect(classifyEndpoint("ws://100.100.100.100:7766/v1/e2ee")).toBe("tailscale");
    expect(classifyEndpoint("ws://100.127.255.254:7766/v1/e2ee")).toBe("tailscale");
    expect(classifyEndpoint("ws://[fd7a:115c:a1e0::1]:7766/v1/e2ee")).toBe("tailscale");
    expect(classifyEndpoint("ws://[fd7a:115c:a1e0:ab12:4843:cd96:6251:1234]:7766/v1/e2ee")).toBe("tailscale");
    expect(classifyEndpoint("wss://build-box.tailnet.ts.net/v1/e2ee")).toBe("tailscale");
    expect(classifyEndpoint("ws://100.63.255.255:7766/v1/e2ee")).toBe("public");
    expect(classifyEndpoint("ws://100.128.0.1:7766/v1/e2ee")).toBe("public");
  });

  test("classifies RFC1918 IPv4 and fc00::/7 IPv6 ULA as lan", () => {
    expect(classifyEndpoint("ws://10.0.0.5:7766/v1/e2ee")).toBe("lan");
    expect(classifyEndpoint("ws://172.16.0.1:7766/v1/e2ee")).toBe("lan");
    expect(classifyEndpoint("ws://172.31.255.254:7766/v1/e2ee")).toBe("lan");
    expect(classifyEndpoint("ws://192.168.1.42:7766/v1/e2ee")).toBe("lan");
    expect(classifyEndpoint("ws://[fc00::1]:7766/v1/e2ee")).toBe("lan");
    expect(classifyEndpoint("ws://[fd12:3456:789a::1]:7766/v1/e2ee")).toBe("lan");
    expect(classifyEndpoint("ws://172.15.255.255:7766/v1/e2ee")).toBe("public");
    expect(classifyEndpoint("ws://172.32.0.1:7766/v1/e2ee")).toBe("public");
  });

  test("classifies public IPs and general hostnames as public", () => {
    expect(classifyEndpoint("ws://8.8.8.8:7766/v1/e2ee")).toBe("public");
    expect(classifyEndpoint("ws://[2001:db8::1]:7766/v1/e2ee")).toBe("public");
    expect(classifyEndpoint("wss://host.example.com/v1/e2ee")).toBe("public");
  });
});

describe("isVirtualInterface", () => {
  test("filters virtual bridges, container interfaces, and loopback", () => {
    for (const name of [
      "lo",
      "lo0",
      "docker0",
      "veth9a1b2c",
      "br-deadbeef",
      "virbr0",
      "cni0",
      "flannel.1",
      "kube-ipvs0",
      "podman0",
    ]) {
      expect(isVirtualInterface(name)).toBe(true);
    }
    for (const name of ["eth0", "en0", "wlan0", "enp3s0", "tailscale0", "utun4", "wg0"]) {
      expect(isVirtualInterface(name)).toBe(false);
    }
  });
});

describe("rankCandidates", () => {
  test("deduplicates URLs, preserves advertised flag, and ranks advertised > tailscale > lan > local > public", () => {
    const input: DirectCandidate[] = [
      { url: "ws://8.8.8.8:7766/v1/e2ee", kind: "public" },
      { url: "ws://127.0.0.1:7766/v1/e2ee", kind: "local" },
      { url: "ws://192.168.1.20:7766/v1/e2ee", kind: "lan" },
      { url: "ws://100.64.0.10:7766/v1/e2ee", kind: "tailscale" },
      { url: "ws://8.8.8.8:7766/v1/e2ee", kind: "public", advertised: true },
      { url: "ws://192.168.1.20:7766/v1/e2ee", kind: "lan" },
      { url: "ws://100.64.0.11:7766/v1/e2ee", kind: "tailscale", advertised: true },
    ];
    expect(rankCandidates(input)).toEqual([
      { url: "ws://100.64.0.11:7766/v1/e2ee", kind: "tailscale", advertised: true },
      { url: "ws://8.8.8.8:7766/v1/e2ee", kind: "public", advertised: true },
      { url: "ws://100.64.0.10:7766/v1/e2ee", kind: "tailscale" },
      { url: "ws://192.168.1.20:7766/v1/e2ee", kind: "lan" },
      { url: "ws://127.0.0.1:7766/v1/e2ee", kind: "local" },
    ]);
  });
});
