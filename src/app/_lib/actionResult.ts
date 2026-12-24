import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  ValidationError,
} from "@/lib/errors";

/** Serializable result of a server action (safe to return to client components). */
export type ActionFailure = {
  ok: false;
  message: string;
  /** field name -> first message */
  fieldErrors?: Record<string, string>;
  /** stable machine code of the underlying error (e.g. "ALREADY_MEMBER", "PERMISSION_DENIED") */
  code?: string;
  /** non-secret echoed form values so inputs survive a failed submit */
  values?: Record<string, string>;
};
export type ActionSuccess<T = undefined> = { ok: true; message?: string; data?: T };
export type ActionResult<T = undefined> = ActionSuccess<T> | ActionFailure;
/** State held by `useActionState` for a form (null before the first submit). */
export type FormState = ActionResult<unknown> | null;

/**
 * Maps a thrown core error to a serialisable failure. Returns null for anything that is not an
 * AppError so callers rethrow it (including Next.js redirect/notFound control-flow errors).
 */
export function toActionFailure(err: unknown): ActionFailure | null {
  if (err instanceof ValidationError) {
    const fieldErrors: Record<string, string> = {};
    for (const [k, v] of Object.entries(err.fieldErrors)) {
      if (v[0]) fieldErrors[k] = v[0];
    }
    return {
      ok: false,
      message: "Please correct the highlighted fields.",
      fieldErrors,
      code: err.code,
    };
  }
  if (err instanceof RateLimitedError) {
    const mins = Math.max(1, Math.ceil(err.retryAfterSec / 60));
    return {
      ok: false,
      message: `Too many attempts. Please try again in ${mins} minute${mins === 1 ? "" : "s"}.`,
      code: err.code,
    };
  }
  if (err instanceof ConflictError) return { ok: false, message: err.message, code: err.code };
  if (err instanceof ForbiddenError) {
    return { ok: false, message: "You do not have permission to do that.", code: err.code };
  }
  if (err instanceof NotFoundError) return { ok: false, message: "Not found.", code: err.code };
  if (err instanceof AppError) {
    return { ok: false, message: "Something went wrong. Please try again.", code: err.code };
  }
  return null;
}

/**
 * Runs `fn`, converting expected core errors into `{ ok: false, ... }`. Unknown errors (bugs, and
 * Next.js redirect control flow) are rethrown. Call `redirect()` OUTSIDE `fn`, or from a
 * returned-ok branch, never inside a try that would swallow it.
 */
export async function runAction<T = undefined>(
  fn: () => Promise<T | void>,
  opts: { values?: Record<string, string>; message?: string } = {},
): Promise<ActionResult<T>> {
  try {
    const data = await fn();
    return { ok: true, message: opts.message, ...(data === undefined ? {} : { data: data as T }) };
  } catch (err) {
    const failure = toActionFailure(err);
    if (!failure) throw err;
    return opts.values ? { ...failure, values: opts.values } : failure;
  }
}
