import { DEFAULT_RELAY_URL } from "@doriface/crypto";
import { describe, expect, test } from "bun:test";
import {
  advertiseUrlsFromEnv,
  directListenFromEnv,
  parseAdvertiseUrls,
  pushServicesFromEnv,
  relayUrlFromEnv,
  webOriginFromEnv,
} from "./env-config.ts";
import { DEFAULT_PUSH_SERVICES } from "./push/deliver.ts";

describe("host env-config", () => {
  test("relayUrlFromEnv uses DORIFACE_RELAY_URL when set, else DEFAULT_RELAY_URL", () => {
    expect(relayUrlFromEnv({})).toBe(DEFAULT_RELAY_URL);
    expect(relayUrlFromEnv({ DORIFACE_RELAY_URL: "  " })).toBe(DEFAULT_RELAY_URL);
    expect(relayUrlFromEnv({ DORIFACE_RELAY_URL: "https://custom.relay.example" })).toBe(
      "https://custom.relay.example",
    );
  });

  test("directListenFromEnv trims DORIFACE_DIRECT_LISTEN and returns undefined when unset", () => {
    expect(directListenFromEnv({})).toBeUndefined();
    expect(directListenFromEnv({ DORIFACE_DIRECT_LISTEN: "  " })).toBeUndefined();
    expect(directListenFromEnv({ DORIFACE_DIRECT_LISTEN: " 0.0.0.0:7767 " })).toBe("0.0.0.0:7767");
  });

  test("advertiseUrlsFromEnv and parseAdvertiseUrls normalize paths, deduplicate and reject bad URLs", () => {
    expect(advertiseUrlsFromEnv({})).toEqual([]);
    expect(
      advertiseUrlsFromEnv({
        DORIFACE_ADVERTISE_URL: "ws://100.64.0.5:7767, wss://box.tailnet.ts.net/v1/e2ee, ws://100.64.0.5:7767/v1/e2ee",
      }),
    ).toEqual(["ws://100.64.0.5:7767/v1/e2ee", "wss://box.tailnet.ts.net/v1/e2ee"]);
    expect(() => parseAdvertiseUrls(["https://not-ws.example"])).toThrow("ws:// or wss://");
    expect(() => parseAdvertiseUrls(["ws://10.0.0.1:7767/other"])).toThrow("/v1/e2ee");
  });

  test("webOriginFromEnv returns undefined when unset and normalizes valid HTTP(S) origins", () => {
    expect(webOriginFromEnv({})).toBeUndefined();
    expect(webOriginFromEnv({ DORIFACE_WEB_ORIGIN: "" })).toBeUndefined();
    expect(webOriginFromEnv({ DORIFACE_WEB_ORIGIN: "https://dori.ninehills.tech/" })).toBe(
      "https://dori.ninehills.tech",
    );
    expect(() => webOriginFromEnv({ DORIFACE_WEB_ORIGIN: "file:///tmp/x" })).toThrow("HTTP(S)");
  });

  test("pushServicesFromEnv defaults to standard browser push services plus dori.ninehills.tech", () => {
    expect(pushServicesFromEnv({})).toEqual(DEFAULT_PUSH_SERVICES);
    expect(DEFAULT_PUSH_SERVICES).toContain("dori.ninehills.tech");
    expect(DEFAULT_PUSH_SERVICES).not.toContain("push-doriface.omo.dev");
    expect(pushServicesFromEnv({ DORIFACE_PUSH_SERVICES: "https://push.custom.example, fcm.googleapis.com " })).toEqual(
      ["push.custom.example", "fcm.googleapis.com"],
    );
  });
});
