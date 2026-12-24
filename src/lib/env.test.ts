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
    expect(() => parseEnv({ ...valid, DATA_ENCRYPTION_KEY: "b".repeat(32) })).toThrowError(
      /DATA_ENCRYPTION_KEY/,
    );
    expect(() =>
      parseEnv({ ...valid, DATA_ENCRYPTION_KEY: Buffer.alloc(16).toString("base64") }),
    ).toThrowError(/DATA_ENCRYPTION_KEY/);
  });

  it("rejects invalid values", () => {
    expect(() => parseEnv({ ...valid, APP_URL: "not-a-url" })).toThrowError(/APP_URL/);
    expect(() => parseEnv({ ...valid, NODE_ENV: "staging" })).toThrowError(/NODE_ENV/);
  });
});
