import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFieldCipher, decryptField, encryptField, resetDefaultCipher } from "./crypto";
import { parseEnv } from "./env";

const envState = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("./env", async (orig) => ({
  ...(await orig<typeof import("./env")>()),
  getEnv: () => envState.env,
}));

const k1 = randomBytes(32).toString("base64");
const k0 = randomBytes(32).toString("base64");
const cipher = createFieldCipher({ currentKeyId: "k1", keys: { k1 } });

const swap = (payload: string, idx: number, value: string) => {
  const parts = payload.split(":");
  parts[idx] = value;
  return parts.join(":");
};
const flip = (b64: string) => {
  const buf = Buffer.from(b64, "base64url");
  buf[0] = buf[0]! ^ 1;
  return buf.toString("base64url");
};

describe("field encryption", () => {
  it("round-trips with and without aad, format v1:<keyId>:iv:tag:data", () => {
    const c = cipher.encryptField("NIC 199012345678");
    expect(c).toMatch(/^v1:k1:[\w-]+:[\w-]+:[\w-]+$/);
    expect(c.split(":")).toHaveLength(5);
    expect(Buffer.from(c.split(":")[2]!, "base64url")).toHaveLength(12);
    expect(cipher.decryptField(c)).toBe("NIC 199012345678");
    const d = cipher.encryptField("secret ünïcode", { aad: "t1|e1" });
    expect(cipher.decryptField(d, { aad: "t1|e1" })).toBe("secret ünïcode");
  });

  it("wrong or missing aad fails", () => {
    const d = cipher.encryptField("x", { aad: "t1|e1" });
    expect(() => cipher.decryptField(d, { aad: "t1|e2" })).toThrow();
    expect(() => cipher.decryptField(d)).toThrow();
  });

  it("same plaintext encrypts differently", () => {
    expect(cipher.encryptField("same")).not.toBe(cipher.encryptField("same"));
  });

  it("tampering with iv, tag or data fails", () => {
    const c = cipher.encryptField("hello world");
    for (const idx of [2, 3, 4]) {
      const parts = c.split(":");
      expect(() => cipher.decryptField(swap(c, idx, flip(parts[idx]!)))).toThrow();
    }
  });

  it("malformed or unknown-key payloads fail with a clear error", () => {
    const c = cipher.encryptField("x");
    expect(() => cipher.decryptField("garbage")).toThrow(/format/i);
    expect(() => cipher.decryptField(swap(c, 0, "v2"))).toThrow(/format|version/i);
    expect(() => cipher.decryptField(swap(c, 1, "k9"))).toThrow(/unknown key/i);
    let msg = "";
    try {
      cipher.decryptField(swap(c, 1, "k9"));
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).not.toContain(k1);
    expect(() => cipher.decryptField(swap(c, 2, "!!!!"))).toThrow(/format/i);
  });

  it("supports key rotation via old keys", () => {
    const oldCipher = createFieldCipher({ currentKeyId: "k0", keys: { k0 } });
    const legacy = oldCipher.encryptField("legacy", { aad: "a" });
    const rotated = createFieldCipher({ currentKeyId: "k1", keys: { k1, k0 } });
    expect(rotated.decryptField(legacy, { aad: "a" })).toBe("legacy");
    expect(rotated.encryptField("new").startsWith("v1:k1:")).toBe(true);
    expect(() => cipher.decryptField(legacy, { aad: "a" })).toThrow(/unknown key/i);
  });

  it("rejects keys that are not 32 bytes", () => {
    expect(() =>
      createFieldCipher({ currentKeyId: "k1", keys: { k1: Buffer.alloc(16).toString("base64") } }),
    ).toThrow(/32 bytes/);
  });
});

describe("env-backed rotation", () => {
  const base = {
    DATABASE_URL: "x",
    DATABASE_MIGRATOR_URL: "x",
    APP_URL: "http://localhost:3000",
    SESSION_PEPPER: "a".repeat(32),
    SMTP_URL: "smtp://localhost",
    MAIL_FROM: "a@b.c",
    NODE_ENV: "test",
  };
  beforeEach(resetDefaultCipher);

  it("old payloads keep decrypting after rotating to a new key id", () => {
    envState.env = parseEnv({ ...base, DATA_ENCRYPTION_KEY: k0 });
    const legacy = encryptField("legacy", { aad: "a" });
    expect(legacy.startsWith("v1:k1:")).toBe(true);

    resetDefaultCipher();
    envState.env = parseEnv({
      ...base,
      DATA_ENCRYPTION_KEY: k1,
      DATA_ENCRYPTION_KEY_ID: "k2",
      DATA_ENCRYPTION_KEYS_OLD: JSON.stringify({ k1: k0 }),
    });
    expect(decryptField(legacy, { aad: "a" })).toBe("legacy");
    expect(encryptField("fresh").startsWith("v1:k2:")).toBe(true);
  });
});
