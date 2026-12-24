import { hash as rawHash } from "@node-rs/argon2";
import { describe, expect, it } from "vitest";
import { COMMON_PASSWORDS } from "./commonPasswords";
import {
  dummyVerify,
  hashPassword,
  needsRehash,
  validatePasswordPolicy,
  verifyPassword,
} from "./password";

describe("password hashing", () => {
  it("hashes with argon2id, verifies, rejects wrong password, salts per call", async () => {
    const a = await hashPassword("correct horse battery");
    const b = await hashPassword("correct horse battery");
    expect(a.startsWith("$argon2id$")).toBe(true);
    expect(a).not.toBe(b);
    expect(await verifyPassword(a, "correct horse battery")).toBe(true);
    expect(await verifyPassword(b, "correct horse battery")).toBe(true);
    expect(await verifyPassword(a, "wrong horse battery")).toBe(false);
  });

  it("verify of a garbage hash returns false and never throws", async () => {
    expect(await verifyPassword("not-a-hash", "x")).toBe(false);
    expect(await verifyPassword("", "x")).toBe(false);
    expect(await verifyPassword("$argon2id$v=19$m=1,t=1,p=1$bad$bad", "x")).toBe(false);
  });

  it("needsRehash: false for current params, true for weaker or foreign hashes", async () => {
    expect(needsRehash(await hashPassword("some password 1"))).toBe(false);
    const weak = await rawHash("some password 1", { memoryCost: 8192, timeCost: 1, parallelism: 1 });
    expect(needsRehash(weak)).toBe(true);
    expect(needsRehash("garbage")).toBe(true);
  });

  it("bounds oversized input", async () => {
    const huge = "a".repeat(10_000);
    await expect(hashPassword(huge)).rejects.toThrow(/exceeds/);
    const h = await hashPassword("correct horse battery");
    expect(await verifyPassword(h, huge)).toBe(false);
  });

  it("dummyVerify resolves without throwing", async () => {
    await expect(dummyVerify()).resolves.toBeUndefined();
  });
});

describe("validatePasswordPolicy", () => {
  const reason = (p: string, c?: { email?: string; name?: string }) => {
    const r = validatePasswordPolicy(p, c);
    return r.ok ? "ok" : r.reason;
  };

  it("rejects short passwords", () => {
    expect(reason("short1")).toBe("too_short");
    expect(reason("123456789")).toBe("too_short");
  });

  it("rejects common passwords incl. variants", () => {
    expect(reason("password123")).toBe("too_common");
    expect(reason("Password123!")).toBe("too_common");
    expect(reason("P@ssw0rd2024")).toBe("too_common");
    expect(reason("QWERTY123456")).toBe("too_common");
    expect(reason("iloveyou1234")).toBe("too_common");
  });

  it("rejects repeats, sequences and keyboard runs", () => {
    expect(reason("aaaaaaaaaa")).toBe("too_common");
    expect(reason("1234567890")).toBe("too_common");
    expect(reason("0987654321")).toBe("too_common");
    expect(reason("abcdefghij")).toBe("too_common");
    expect(reason("qwertyuiop")).toBe("too_common");
    expect(reason("asdfghjklz")).toBe("too_common");
  });

  it("rejects passwords containing email local-part or name tokens", () => {
    const ctx = { email: "ravindu.ranasinghe@example.com", name: "Ravindu Ranasinghe" };
    expect(reason("xx-ravindu.ranasinghe-9", ctx)).toBe("too_common");
    expect(reason("my-Ranasinghe-secret", ctx)).toBe("too_common");
    expect(reason("Tr0ub4dor&3x9Zq", ctx)).toBe("ok");
    // short name tokens (<4) are ignored
    expect(reason("zq-Bob-9xKw-Lp3v", { name: "Bob Li" })).toBe("ok");
  });

  it("enforces max length and counts code points", () => {
    expect(reason("x".repeat(10_000))).toBe("too_long");
    expect(reason("k7Vq-m2Xp-9Lw4".repeat(80))).toBe("too_long");
    expect(reason("\u{1F600}".repeat(9))).toBe("too_short");
    expect(reason("\u{1F600}".repeat(10))).toBe("too_common");
  });

  it("splits the email local part into tokens", () => {
    expect(reason("zz-ranasinghe-9Kq", { email: "ravindu.ranasinghe@example.com" })).toBe("too_common");
  });

  it("accepts a strong password", () => {
    expect(reason("k7Vq-m2Xp-9Lw4")).toBe("ok");
  });

  it("bundles at least 500 lower-case common passwords", () => {
    expect(COMMON_PASSWORDS.size).toBeGreaterThanOrEqual(500);
    for (const p of COMMON_PASSWORDS) expect(p).toBe(p.toLowerCase());
  });
});
