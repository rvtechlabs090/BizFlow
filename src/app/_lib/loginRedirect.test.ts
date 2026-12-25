import { describe, expect, it } from "vitest";
import { buildLoginUrl, trustedPathname, buildSelectWorkspaceUrl } from "./loginRedirect";

describe("buildLoginUrl", () => {
  it("encodes a safe deep link into ?next", () => {
    expect(buildLoginUrl("/settings/users?page=2")).toBe(
      "/login?next=" + encodeURIComponent("/settings/users?page=2"),
    );
  });

  it.each([
    null,
    undefined,
    "",
    "/",
    "//evil.com",
    "https://evil.com",
    "/\\evil.com",
    "/a\tb",
    "/a\nb",
    "/a\rb",
    "/a\\b",
    "/%2fevil.com",
    "javascript:alert(1)",
    "/login",
    "/login?next=/x",
    "/" + "a".repeat(3000),
  ])("never carries %j", (raw) => {
    expect(buildLoginUrl(raw as string | null | undefined)).toBe("/login");
  });

  it("never produces a next that the sanitiser would reject", () => {
    for (const raw of ["/ok", "//x", "/a\tb", "/%5cx", "/dashboard#f"]) {
      const url = buildLoginUrl(raw);
      const next = new URL(url, "http://x").searchParams.get("next");
      if (next !== null) expect(next.startsWith("/") && !next.startsWith("//")).toBe(true);
    }
  });
});

describe("buildSelectWorkspaceUrl", () => {
  it("carries a safe next and drops unsafe ones", () => {
    expect(buildSelectWorkspaceUrl("/inventory")).toBe("/select-workspace?next=" + encodeURIComponent("/inventory"));
    expect(buildSelectWorkspaceUrl("//evil.com")).toBe("/select-workspace");
    expect(buildSelectWorkspaceUrl(null)).toBe("/select-workspace");
    expect(buildSelectWorkspaceUrl("/select-workspace")).toBe("/select-workspace");
  });
});

describe("trustedPathname", () => {
  const h = (o: Record<string, string>) => (n: string) => o[n] ?? null;
  it("ignores x-pathname unless the proxy also set x-nonce", () => {
    expect(trustedPathname(h({ "x-pathname": "/evil" }))).toBeNull();
    expect(trustedPathname(h({ "x-pathname": "/a?b=1", "x-nonce": "abc" }))).toBe("/a?b=1");
  });
});
