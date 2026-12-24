import { describe, expect, it } from "vitest";
import { redactForAudit } from "./redact";

describe("redactForAudit", () => {
  it("redacts sensitive keys case-insensitively, including nested and in arrays", () => {
    const input = {
      Password: "p",
      password_hash: "h",
      passwordHash: "h",
      TOKEN: "t",
      token_hash: "x",
      tokenHash: "x",
      secret: "s",
      mfa_secret: "m",
      Authorization: "Bearer x",
      cookie: "c",
      bankAccountNo: "123",
      bank_account_no: "123",
      NIC: "991234567V",
      keep: "ok",
      nested: { user: { token: "t", name: "n" } },
      list: [{ secret: "s", id: 1 }, "plain"],
    };
    const out = redactForAudit(input) as Record<string, unknown>;
    for (const k of [
      "Password", "password_hash", "passwordHash", "TOKEN", "token_hash", "tokenHash",
      "secret", "mfa_secret", "Authorization", "cookie", "bankAccountNo", "bank_account_no", "NIC",
    ]) {
      expect(out[k]).toBe("[redacted]");
    }
    expect(out.keep).toBe("ok");
    expect(out.nested).toEqual({ user: { token: "[redacted]", name: "n" } });
    expect(out.list).toEqual([{ secret: "[redacted]", id: 1 }, "plain"]);
  });

  it("does not mutate the input", () => {
    const input = { password: "p", a: { token: "t" }, l: [{ secret: "s" }] };
    const snapshot = JSON.parse(JSON.stringify(input));
    redactForAudit(input);
    expect(input).toEqual(snapshot);
  });

  it("converts Date to ISO string and bigint to string", () => {
    const out = redactForAudit({ d: new Date("2026-01-02T03:04:05.000Z"), n: BigInt(12) });
    expect(out).toEqual({ d: "2026-01-02T03:04:05.000Z", n: "12" });
  });

  it("handles cycles without throwing", () => {
    const a: Record<string, unknown> = { name: "a" };
    a.self = a;
    const out = redactForAudit(a) as Record<string, unknown>;
    expect(out.name).toBe("a");
    expect(out.self).toBe("[circular]");
  });

  it("passes primitives and null through; undefined stays undefined", () => {
    expect(redactForAudit(null)).toBeNull();
    expect(redactForAudit(5)).toBe(5);
    expect(redactForAudit("x")).toBe("x");
    expect(redactForAudit(undefined)).toBeUndefined();
  });

  it("does not treat a shared (non-cyclic) reference as circular", () => {
    const shared = { v: 1 };
    expect(redactForAudit({ a: shared, b: shared })).toEqual({ a: { v: 1 }, b: { v: 1 } });
  });
});
