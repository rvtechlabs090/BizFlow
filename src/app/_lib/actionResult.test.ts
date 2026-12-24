import { describe, expect, it } from "vitest";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  UnauthenticatedError,
  ValidationError,
} from "@/lib/errors";
import { runAction, toActionFailure } from "./actionResult";

describe("toActionFailure", () => {
  it("maps ValidationError to first message per field", () => {
    const r = toActionFailure(new ValidationError({ password: ["too short", "x"], name: ["bad"] }));
    expect(r).toMatchObject({
      ok: false,
      fieldErrors: { password: "too short", name: "bad" },
      code: "validation_failed",
    });
  });

  it("maps ConflictError keeping its curated message and code", () => {
    expect(toActionFailure(new ConflictError("ALREADY_MEMBER", "This person is already a member"))).toEqual({
      ok: false,
      message: "This person is already a member",
      code: "ALREADY_MEMBER",
    });
  });

  it("maps ForbiddenError without leaking internals", () => {
    const r = toActionFailure(new ForbiddenError("PERMISSION_DENIED", "secret detail"));
    expect(r?.message).toBe("You do not have permission to do that.");
    expect(r?.code).toBe("PERMISSION_DENIED");
  });

  it("maps NotFoundError and RateLimitedError", () => {
    expect(toActionFailure(new NotFoundError("row 42 missing"))?.message).toBe("Not found.");
    expect(toActionFailure(new RateLimitedError(30))?.message).toBe(
      "Too many attempts. Please try again in 1 minute.",
    );
    expect(toActionFailure(new RateLimitedError(600))?.message).toContain("10 minutes");
  });

  it("maps other AppErrors generically and ignores non-AppErrors", () => {
    expect(toActionFailure(new UnauthenticatedError())?.message).toBe(
      "Something went wrong. Please try again.",
    );
    expect(toActionFailure(new Error("boom"))).toBeNull();
    expect(toActionFailure("str")).toBeNull();
  });
});

describe("runAction", () => {
  it("wraps success with data", async () => {
    expect(await runAction(async () => 5)).toEqual({ ok: true, message: undefined, data: 5 });
    expect(await runAction(async () => {})).toMatchObject({ ok: true });
  });

  it("converts expected errors and echoes values", async () => {
    const r = await runAction(
      async () => {
        throw new ValidationError({ email: ["bad"] });
      },
      { values: { email: "x" } },
    );
    expect(r).toMatchObject({ ok: false, fieldErrors: { email: "bad" }, values: { email: "x" } });
  });

  it("rethrows unknown errors (including redirects)", async () => {
    await expect(
      runAction(async () => {
        throw new Error("NEXT_REDIRECT");
      }),
    ).rejects.toThrow("NEXT_REDIRECT");
  });
});
