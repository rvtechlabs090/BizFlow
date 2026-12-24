import { describe, expect, it } from "vitest";
import { generateToken, hashToken, timingSafeEqualHex } from "./tokens";

describe("tokens", () => {
  it("hash matches hashToken and is sha256 hex", () => {
    const { token, hash } = generateToken();
    expect(hashToken(token)).toBe(hash);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is 256-bit base64url and unique", () => {
    const a = generateToken();
    const b = generateToken();
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.token).not.toBe(b.token);
    expect(a.hash).not.toBe(b.hash);
  });

  it("timingSafeEqualHex compares safely", () => {
    const { hash } = generateToken();
    expect(timingSafeEqualHex(hash, hash)).toBe(true);
    expect(timingSafeEqualHex(hash, generateToken().hash)).toBe(false);
    expect(timingSafeEqualHex(hash, "abc")).toBe(false);
    expect(timingSafeEqualHex("zz", "zz")).toBe(true);
  });
});
