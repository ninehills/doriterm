import { describe, expect, test } from "bun:test";
import { sourceKeyOf } from "./source-key.ts";

describe("sourceKeyOf", () => {
  test("normalizes IPv4, IPv4-mapped IPv6, IPv6 /64, unparseable values and missing headers", () => {
    expect(sourceKeyOf(null)).toBe("unknown");
    expect(sourceKeyOf(undefined)).toBe("unknown");
    expect(sourceKeyOf("   ")).toBe("unknown");
    expect(sourceKeyOf("203.0.113.42")).toBe("203.0.113.42");
    expect(sourceKeyOf("::ffff:203.0.113.42")).toBe("203.0.113.42");
    expect(sourceKeyOf("0:0:0:0:0:ffff:cb00:712a")).toBe("203.0.113.42");
    expect(sourceKeyOf("2001:0db8:0000:0001:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:0:1::/64");
    expect(sourceKeyOf("2001:db8:0:1::99")).toBe("2001:db8:0:1::/64");
    expect(sourceKeyOf("[2001:db8::1]")).toBe("2001:db8:0:0::/64");
    expect(sourceKeyOf("not-an-ip")).toBe("not-an-ip");
  });
});
