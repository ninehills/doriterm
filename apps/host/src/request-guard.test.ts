import { describe, expect, test } from "bun:test";
import { hostAllowed, hostnameOf, originAllowed, ownHostNames } from "./request-guard.ts";

const names = new Set(["studio.local"]);

describe("hostAllowed", () => {
  test.each([
    "127.0.0.1:7766",
    "[::1]:1",
    "localhost:7766",
    "192.0.2.7",
    "[2001:db8::1]:7766",
    "studio.local",
    "Studio.Local:80",
  ])("admits %p, which names this machine", (header) => {
    expect(hostAllowed(header, names)).toBe(true);
  });

  test.each([
    "other-name.example",
    "127.0.0.1.other-name.example",
    "localhost.other-name.example",
    "x@127.0.0.1",
    "127.0.0.1/x",
    "127.0.0.1?x",
    "",
    undefined,
  ])("refuses %p", (header) => {
    expect(hostAllowed(header, names)).toBe(false);
  });
});

test("hostnameOf strips the port and brackets and lowercases", () => {
  expect(hostnameOf("[::1]:7766")).toBe("::1");
  expect(hostnameOf("Example:80")).toBe("example");
  expect(hostnameOf("x@127.0.0.1")).toBeUndefined();
});

describe("originAllowed", () => {
  test.each([
    undefined,
    "",
    "app://doriface",
    "app://DORIFACE",
    "http://127.0.0.1:5173",
    "http://localhost:3000",
    "http://[::1]:9",
    "https://dori.ninehills.tech",
  ])("admits %p", (origin) => {
    expect(originAllowed(origin)).toBe(true);
  });

  test.each([
    "https://other-site.example",
    "null",
    "app://other",
    "file://",
    "https://dori.ninehills.tech.other-site.example",
    "http://127.0.0.1.other-site.example",
  ])("refuses %p", (origin) => {
    expect(originAllowed(origin)).toBe(false);
  });
});

test("ownHostNames holds the bind names and the machine's full, short and mDNS names, never an IP literal", () => {
  expect([...ownHostNames(["127.0.0.1", "Studio.lan", "::"], "Studio.lan")].toSorted()).toEqual([
    "studio",
    "studio.lan",
    "studio.local",
  ]);
});
