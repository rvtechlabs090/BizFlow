import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

const valid = {
  DATABASE_URL: "postgres://bizos_app:pw@localhost:5432/bizos",
  DATABASE_MIGRATOR_URL: "postgres://bizos_migrator:pw@localhost:5432/bizos",
  APP_URL: "http://localhost:3000",
  SESSION_PEPPER: "a".repeat(32),
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  SMTP_URL: "smtp://localhost:1025",
  MAIL_FROM: "BizOS <no-reply@bizos.local>",
  NODE_ENV: "test",
};

describe("parseEnv", () => {
  it("throws naming every missing variable", () => {
    expect(() => parseEnv({})).toThrowError(/DATABASE_URL/);
    expect(() => parseEnv({})).toThrowError(/SESSION_PEPPER/);
  });

  it("returns a typed env for valid input", () => {
    const env = parseEnv(valid);
    expect(env.DATABASE_URL).toBe(valid.DATABASE_URL);
    expect(env.NODE_ENV).toBe("test");
  });

  it("requires DATA_ENCRYPTION_KEY to be base64 of 32 bytes", () => {
    expect(() =>
      parseEnv({ ...valid, DATA_ENCRYPTION_KEY: "b".repeat(32) }),
    ).toThrowError(/DATA_ENCRYPTION_KEY/);
    expect(() =>
      parseEnv({
        ...valid,
        DATA_ENCRYPTION_KEY: Buffer.alloc(16).toString("base64"),
      }),
    ).toThrowError(/DATA_ENCRYPTION_KEY/);
  });

  it("requires an absolute FILE_STORAGE_DIR in production only", () => {
    const prod = { ...valid, NODE_ENV: "production", DATA_ENCRYPTION_KEY: Buffer.from("0123456789abcdef0123456789abcdef").toString("base64") };
    expect(() => parseEnv({ ...prod, FILE_STORAGE_DIR: "./storage" })).toThrowError(/FILE_STORAGE_DIR/);
    expect(() => parseEnv({ ...prod })).toThrowError(/FILE_STORAGE_DIR/);
    expect(parseEnv({ ...prod, FILE_STORAGE_DIR: "/var/lib/bizos/files" }).FILE_STORAGE_DIR).toBe("/var/lib/bizos/files");
    expect(parseEnv({ ...prod, FILE_STORAGE_DIR: "C:\\data\\files" }).FILE_STORAGE_DIR).toBe("C:\\data\\files");
    expect(parseEnv({ ...valid, FILE_STORAGE_DIR: "./storage" }).FILE_STORAGE_DIR).toBe("./storage");
  });

  it("rejects placeholder (all-equal-byte) keys in production only", () => {
    const zero = Buffer.alloc(32).toString("base64");
    expect(() =>
      parseEnv({ ...valid, NODE_ENV: "production", DATA_ENCRYPTION_KEY: zero }),
    ).toThrowError(/DATA_ENCRYPTION_KEY/);
    expect(() =>
      parseEnv({
        ...valid,
        NODE_ENV: "development",
        DATA_ENCRYPTION_KEY: zero,
      }),
    ).not.toThrow();
    expect(() =>
      parseEnv({
        ...valid,
        NODE_ENV: "production",
        FILE_STORAGE_DIR: "/var/lib/bizos/files",
        DATA_ENCRYPTION_KEY: Buffer.from(
          "0123456789abcdef0123456789ABCDEF",
        ).toString("base64"),
      }),
    ).not.toThrow();
  });

  it("validates key id and old keys without quoting them", () => {
    const old = Buffer.alloc(32, 9).toString("base64");
    const e = parseEnv({
      ...valid,
      DATA_ENCRYPTION_KEYS_OLD: JSON.stringify({ k0: old }),
    });
    expect(e.DATA_ENCRYPTION_KEY_ID).toBe("k1");
    expect(e.DATA_ENCRYPTION_KEYS_OLD).toEqual({ k0: old });
    expect(() =>
      parseEnv({ ...valid, DATA_ENCRYPTION_KEY_ID: "bad:id" }),
    ).toThrowError(/KEY_ID/);
    expect(() =>
      parseEnv({
        ...valid,
        DATA_ENCRYPTION_KEYS_OLD: JSON.stringify({ k1: old }),
      }),
    ).toThrowError(/current DATA_ENCRYPTION_KEY_ID/);
    let msg = "";
    try {
      parseEnv({ ...valid, DATA_ENCRYPTION_KEYS_OLD: `{"k0":"${old}"` });
    } catch (err) {
      msg = (err as Error).message;
    }
    expect(msg).toMatch(/DATA_ENCRYPTION_KEYS_OLD/);
    expect(msg).not.toContain(old);
    expect(() =>
      parseEnv({ ...valid, DATA_ENCRYPTION_KEYS_OLD: '{"k0":"short"}' }),
    ).toThrowError(/DATA_ENCRYPTION_KEYS_OLD/);
  });

  it("rejects invalid values", () => {
    expect(() => parseEnv({ ...valid, APP_URL: "not-a-url" })).toThrowError(
      /APP_URL/,
    );
    expect(() => parseEnv({ ...valid, NODE_ENV: "staging" })).toThrowError(
      /NODE_ENV/,
    );
  });

  it("EVENTS_CRON_SECRET is optional and needs 32+ chars when set", () => {
    expect(parseEnv(valid).EVENTS_CRON_SECRET).toBeUndefined();
    expect(parseEnv({ ...valid, EVENTS_CRON_SECRET: "" }).EVENTS_CRON_SECRET).toBeUndefined();
    expect(parseEnv({ ...valid, EVENTS_CRON_SECRET: "s".repeat(32) }).EVENTS_CRON_SECRET).toBe("s".repeat(32));
    expect(() => parseEnv({ ...valid, EVENTS_CRON_SECRET: "short" })).toThrowError(/EVENTS_CRON_SECRET/);
  });

  it("defaults TRUSTED_PROXY_COUNT to 1 and validates it", () => {
    expect(parseEnv(valid).TRUSTED_PROXY_COUNT).toBe(1);
    expect(parseEnv({ ...valid, TRUSTED_PROXY_COUNT: "0" }).TRUSTED_PROXY_COUNT).toBe(0);
    expect(parseEnv({ ...valid, TRUSTED_PROXY_COUNT: "2" }).TRUSTED_PROXY_COUNT).toBe(2);
    expect(() => parseEnv({ ...valid, TRUSTED_PROXY_COUNT: "-1" })).toThrowError(/TRUSTED_PROXY_COUNT/);
    expect(() => parseEnv({ ...valid, TRUSTED_PROXY_COUNT: "x" })).toThrowError(/TRUSTED_PROXY_COUNT/);
  });
});
