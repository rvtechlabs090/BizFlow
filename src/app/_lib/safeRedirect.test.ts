import { describe, expect, it } from "vitest";
import { safeRedirectTarget } from "./safeRedirect";

describe("safeRedirectTarget", () => {
  it("accepts same-origin relative paths, queries and fragments", () => {
    expect(safeRedirectTarget("/settings/users")).toBe("/settings/users");
    expect(safeRedirectTarget("/dashboard?x=1#a")).toBe("/dashboard?x=1#a");
    expect(safeRedirectTarget("/")).toBe("/");
  });

  it.each([
    "//evil.com",
    "//evil.com/path",
    "/\\evil.com",
    "\\\\evil.com",
    "https://evil.com",
    "http://evil.com/x",
    "javascript:alert(1)",
    "data:text/html,x",
    "evil.com",
    "dashboard",
    "",
    "   ",
    "/%2fevil.com",
    "/%5Cevil.com",
    "/ok\nHost: evil",
    "/a\\b",
    "/\t/evil.com",
  ])("rejects %j", (bad) => {
    expect(safeRedirectTarget(bad)).toBe("/dashboard");
  });

  it("rejects non-strings and honours a custom fallback", () => {
    expect(safeRedirectTarget(undefined)).toBe("/dashboard");
    expect(safeRedirectTarget(["/x"])).toBe("/dashboard");
    expect(safeRedirectTarget("//x", "/home")).toBe("/home");
  });

  it("rejects overly long targets", () => {
    expect(safeRedirectTarget("/" + "a".repeat(3000))).toBe("/dashboard");
  });
});
