import { describe, expect, it } from "vitest";
import { ipThrottleKey } from "./throttle";

describe("ipThrottleKey", () => {
  it("builds a prefixed key for a known ip", () => {
    expect(ipThrottleKey("login", "1.2.3.4")).toBe("login:ip:1.2.3.4");
  });
  it("returns null (skip the throttle) when the ip is unknown", () => {
    expect(ipThrottleKey("login", "unknown")).toBeNull();
    expect(ipThrottleKey("reset", "")).toBeNull();
  });
});
