export class AppError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class NotFoundError extends AppError {
  constructor(message = "Not found") {
    super(message, 404, "not_found");
  }
}

export class ForbiddenError extends AppError {
  constructor(code = "forbidden", message = "Forbidden") {
    super(message, 403, code);
  }
}

export class UnauthenticatedError extends AppError {
  constructor(message = "Authentication required") {
    super(message, 401, "unauthenticated");
  }
}

export class ValidationError extends AppError {
  constructor(readonly fieldErrors: Record<string, string[]>) {
    super("Validation failed", 422, "validation_failed");
  }
}

export class ConflictError extends AppError {
  constructor(code: string, message = "Conflict") {
    super(message, 409, code);
  }
}

export class RateLimitedError extends AppError {
  constructor(readonly retryAfterSec: number) {
    super("Too many requests", 429, "rate_limited");
  }
}
