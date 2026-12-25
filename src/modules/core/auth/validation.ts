import { z } from "zod";
import { ValidationError } from "@/lib/errors";
import { MAX_PASSWORD_LENGTH, type PasswordPolicyResult } from "./password";
import { normalizeEmail } from "./normalizeEmail";

export const MAX_EMAIL_LENGTH = 254;

/** Normalized (trim/NFKC/lowercase) and syntactically valid email. */
export const emailSchema = z
  .string()
  .max(MAX_EMAIL_LENGTH * 2, "Enter a valid email address")
  .transform(normalizeEmail)
  .pipe(z.email("Enter a valid email address").max(MAX_EMAIL_LENGTH, "Email is too long"));

/** Cheap length bound only; strength rules live in validatePasswordPolicy. */
export const passwordInput = z
  .string()
  .refine(
    (p) => p.length <= MAX_PASSWORD_LENGTH * 2 && [...p].length <= MAX_PASSWORD_LENGTH,
    `Password must be at most ${MAX_PASSWORD_LENGTH} characters`,
  );

export const registerSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(100, "Name is too long"),
  email: emailSchema,
  password: passwordInput,
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const resetPasswordSchema = z.object({
  token: z.string().min(1).max(512),
  password: passwordInput,
});

/** First message per field path. */
export function toFieldErrors(err: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of err.issues) {
    const key = issue.path.join(".") || "_";
    if (!(key in out)) out[key] = issue.message;
  }
  return out;
}

export function fieldValidationError(fields: Record<string, string>): ValidationError {
  return new ValidationError(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, [v]])));
}

export function passwordPolicyMessage(
  reason: Extract<PasswordPolicyResult, { ok: false }>["reason"],
): string {
  switch (reason) {
    case "too_short":
      return "Password must be at least 10 characters";
    case "too_common":
      return "Password is too common or easy to guess; choose something less predictable";
    case "too_long":
      return `Password must be at most ${MAX_PASSWORD_LENGTH} characters`;
  }
}

/** Parses with a schema, throwing ValidationError with field messages. */
export function parseOrThrow<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const r = schema.safeParse(input);
  if (!r.success) throw fieldValidationError(toFieldErrors(r.error));
  return r.data;
}
