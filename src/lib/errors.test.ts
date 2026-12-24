import { describe, expect, it } from "vitest";
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  UnauthenticatedError,
  ValidationError,
} from "./errors";

describe("errors", () => {
  it("maps to HTTP statuses", () => {
    expect(new NotFoundError().status).toBe(404);
    expect(new ForbiddenError().status).toBe(403);
    expect(new UnauthenticatedError().status).toBe(401);
    expect(new ValidationError({ email: ["bad"] }).status).toBe(422);
    expect(new ConflictError("email_taken").status).toBe(409);
    expect(new RateLimitedError(30).status).toBe(429);
  });

  it("carries details", () => {
    expect(new RateLimitedError(30).retryAfterSec).toBe(30);
    expect(new ConflictError("email_taken").code).toBe("email_taken");
    expect(new ForbiddenError("last_owner").code).toBe("last_owner");
    expect(new ValidationError({ email: ["bad"] }).fieldErrors).toEqual({ email: ["bad"] });
  });

  it("all extend AppError and Error", () => {
    const e = new NotFoundError();
    expect(e).toBeInstanceOf(AppError);
    expect(e).toBeInstanceOf(Error);
  });
});
