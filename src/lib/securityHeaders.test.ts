import { describe, expect, it } from "vitest";
import { buildSecurityHeaders, generateNonce } from "./securityHeaders";

describe("buildSecurityHeaders", () => {
  const prod = buildSecurityHeaders({ nonce: "abc123", isProd: true });
  const dev = buildSecurityHeaders({ nonce: "abc123", isProd: false });

  it("sets the baseline headers in every environment", () => {
    for (const h of [prod, dev]) {
      expect(h["X-Content-Type-Options"]).toBe("nosniff");
      expect(h["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
      expect(h["Permissions-Policy"]).toContain("camera=()");
      expect(h["X-Frame-Options"]).toBe("DENY");
      expect(h["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
      expect(h["Content-Security-Policy"]).toContain("default-src 'self'");
      expect(h["Content-Security-Policy"]).toContain("object-src 'none'");
      expect(h["Content-Security-Policy"]).toContain("form-action 'self'");
    }
  });

  it("uses the nonce and never allows unsafe-inline scripts", () => {
    for (const h of [prod, dev]) {
      const script = h["Content-Security-Policy"]!.split("; ").find((d) => d.startsWith("script-src"))!;
      expect(script).toContain("'nonce-abc123'");
      expect(script).not.toContain("'unsafe-inline'");
    }
  });

  it("is stricter in production: no eval, no websockets, HSTS, upgrade-insecure-requests", () => {
    expect(prod["Content-Security-Policy"]).not.toContain("unsafe-eval");
    expect(prod["Content-Security-Policy"]).not.toContain("ws:");
    expect(prod["Content-Security-Policy"]).toContain("upgrade-insecure-requests");
    expect(prod["Strict-Transport-Security"]).toContain("max-age=63072000");
    expect(dev["Content-Security-Policy"]).toContain("'unsafe-eval'");
    expect(dev["Strict-Transport-Security"]).toBeUndefined();
  });
});

describe("generateNonce", () => {
  it("is base64 and unique per call", () => {
    const a = generateNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(a).not.toBe(generateNonce());
  });
});
