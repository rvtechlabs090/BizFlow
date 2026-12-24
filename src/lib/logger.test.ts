import { afterEach, describe, expect, it, vi } from "vitest";
import { logger, redact } from "./logger";

describe("logger", () => {
  afterEach(() => vi.restoreAllMocks());

  it("redacts sensitive keys, including nested", () => {
    const out = redact({ user: "a", password: "x", nested: { Token: "t", ok: 1 }, authorization: "b", cookie: "c" });
    expect(out).toEqual({
      user: "a",
      password: "[REDACTED]",
      nested: { Token: "[REDACTED]", ok: 1 },
      authorization: "[REDACTED]",
      cookie: "[REDACTED]",
    });
  });

  it("never prints redacted values", () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    logger.info("login", { password: "hunter2" });
    expect(JSON.stringify(spy.mock.calls)).not.toContain("hunter2");
  });
});
