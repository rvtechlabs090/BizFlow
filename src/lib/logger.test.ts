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
  it("keeps Error name, message and stack", () => {
    const out = redact({ err: new Error("boom") }) as { err: { name: string; message: string; stack?: string } };
    expect(out.err.name).toBe("Error");
    expect(out.err.message).toBe("boom");
    expect(out.err.stack).toContain("boom");
  });

  it("redacts sensitive enumerable props on an Error", () => {
    const err = Object.assign(new Error("x"), { token: "secret", detail: { password: "p" } });
    const out = JSON.stringify(redact({ err }));
    expect(out).not.toContain("secret");
    expect(out).not.toContain('"p"');
    expect(out).toContain("[REDACTED]");
  });

  it("converts Date to ISO string", () => {
    const d = new Date("2026-01-02T03:04:05.000Z");
    expect(redact({ at: d })).toEqual({ at: "2026-01-02T03:04:05.000Z" });
  });

  it("does not throw on circular references", () => {
    const a: Record<string, unknown> = { name: "a" };
    a.self = a;
    expect(redact(a)).toEqual({ name: "a", self: "[circular]" });
    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    expect(() => logger.info("c", { a })).not.toThrow();
    spy.mockRestore();
  });

  it("does not throw on BigInt", () => {
    expect(redact({ n: BigInt(10) })).toEqual({ n: "10" });
    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    expect(() => logger.info("b", { n: BigInt(10) })).not.toThrow();
    spy.mockRestore();
  });

  it("lets level, msg and time win over caller fields", () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    logger.info("real", { msg: "fake", level: "error", time: "x", extra: 1 });
    const line = JSON.parse(spy.mock.calls[0]![0] as string);
    expect(line.msg).toBe("real");
    expect(line.level).toBe("info");
    expect(line.time).not.toBe("x");
    expect(line.extra).toBe(1);
  });
});
