import { describe, expect, it } from "vitest";
import { extractClientIp, sanitizeRequestId } from "./clientIp";

describe("extractClientIp", () => {
  it("takes the Nth hop from the right (count 1 = last entry)", () => {
    expect(extractClientIp("203.0.113.9", 1)).toBe("203.0.113.9");
    expect(extractClientIp("1.1.1.1, 203.0.113.9", 1)).toBe("203.0.113.9");
    expect(extractClientIp("1.1.1.1, 203.0.113.9, 10.0.0.2", 2)).toBe("203.0.113.9");
  });

  it("strips a trailing port from IPv4 and brackets from IPv6", () => {
    expect(extractClientIp("1.2.3.4:5678", 1)).toBe("1.2.3.4");
    expect(extractClientIp("9.9.9.9, 1.2.3.4:5678", 1)).toBe("1.2.3.4");
    expect(extractClientIp("[::1]:80", 1)).toBe("::1");
    expect(extractClientIp("[2001:db8::1]", 1)).toBe("2001:db8::1");
    expect(extractClientIp("2001:db8::1", 1)).toBe("2001:db8::1");
  });

  it("ignores a spoofed leading hop", () => {
    expect(extractClientIp("6.6.6.6, 198.51.100.7", 1)).toBe("198.51.100.7");
  });

  it("is unknown for a missing, short or zero-count header", () => {
    expect(extractClientIp(null, 1)).toBe("unknown");
    expect(extractClientIp("", 1)).toBe("unknown");
    expect(extractClientIp("1.2.3.4", 2)).toBe("unknown");
    expect(extractClientIp("1.2.3.4", 0)).toBe("unknown");
  });

  it("accepts IPv6 and rejects garbage", () => {
    expect(extractClientIp("2001:db8::1", 1)).toBe("2001:db8::1");
    expect(extractClientIp("x, <script>", 1)).toBe("unknown");
    expect(extractClientIp("not an ip", 1)).toBe("unknown");
    expect(extractClientIp("1.2.3.4'; drop", 1)).toBe("unknown");
    expect(extractClientIp("a".repeat(46), 1)).toBe("unknown");
  });
});

describe("sanitizeRequestId", () => {
  it("keeps safe ids", () => {
    expect(sanitizeRequestId("abc-123_DEF456")).toBe("abc-123_DEF456");
  });
  it.each([null, "", "short", "has space in it", "bad\nid-12345", "x".repeat(65), "<script>alert1</script>"])(
    "generates a fresh id for %j",
    (raw) => {
      const id = sanitizeRequestId(raw);
      expect(id).not.toBe(raw);
      expect(id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    },
  );
});
