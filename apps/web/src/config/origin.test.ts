import { describe, expect, test } from "bun:test";
import { FALLBACK_ORIGIN, hostLabel, resolveWebOrigins } from "./origin.ts";

describe("resolveWebOrigins", () => {
  test("falls back to dori.ninehills.tech outside an https browser origin", () => {
    expect(resolveWebOrigins({}, {})).toEqual({
      origin: FALLBACK_ORIGIN,
      relayUrl: "wss://dori.ninehills.tech",
      telemetryEndpoint: FALLBACK_ORIGIN,
      getOrigin: FALLBACK_ORIGIN,
      pushBridge: FALLBACK_ORIGIN,
      privacyUrl: `${FALLBACK_ORIGIN}/privacy/`,
      telemetryNoticeUrl: `${FALLBACK_ORIGIN}/telemetry/`,
    });
  });

  test("adapts to same-origin https location when VITE_DORITERM_ORIGIN is unset", () => {
    const scope = { location: { protocol: "https:", origin: "https://term.example.org" } };
    expect(resolveWebOrigins({}, scope)).toEqual({
      origin: "https://term.example.org",
      relayUrl: "wss://term.example.org",
      telemetryEndpoint: "https://term.example.org",
      getOrigin: "https://term.example.org",
      pushBridge: "https://term.example.org",
      privacyUrl: "https://term.example.org/privacy/",
      telemetryNoticeUrl: "https://term.example.org/telemetry/",
    });
  });

  test("ignores http loopback location unless explicitly configured via env", () => {
    const scope = { location: { protocol: "http:", origin: "http://127.0.0.1:5173" } };
    expect(resolveWebOrigins({}, scope).origin).toBe(FALLBACK_ORIGIN);
    expect(resolveWebOrigins({ VITE_DORITERM_ORIGIN: "http://127.0.0.1:8092" }, scope)).toMatchObject({
      origin: "http://127.0.0.1:8092",
      relayUrl: "ws://127.0.0.1:8092",
      telemetryEndpoint: "http://127.0.0.1:8092",
      getOrigin: "http://127.0.0.1:8092",
      pushBridge: "http://127.0.0.1:8092",
    });
  });

  test("per-service env overrides take precedence over origin and normalize relay scheme", () => {
    const resolved = resolveWebOrigins(
      {
        VITE_DORITERM_ORIGIN: "https://app.example.org/",
        VITE_DORITERM_RELAY_URL: "https://relay.example.org/",
        VITE_DORITERM_TELEMETRY_ENDPOINT: "https://telemetry.example.org/",
        VITE_DORITERM_GET_ORIGIN: "https://get.example.org/",
        VITE_DORITERM_PUSH_BRIDGE: "https://push.example.org/",
      },
      {},
    );
    expect(resolved).toEqual({
      origin: "https://app.example.org",
      relayUrl: "wss://relay.example.org",
      telemetryEndpoint: "https://telemetry.example.org",
      getOrigin: "https://get.example.org",
      pushBridge: "https://push.example.org",
      privacyUrl: "https://app.example.org/privacy/",
      telemetryNoticeUrl: "https://app.example.org/telemetry/",
    });
    expect(hostLabel(resolved.telemetryEndpoint)).toBe("telemetry.example.org");
  });
});
