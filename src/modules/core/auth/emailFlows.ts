import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import type { Db } from "../db/client";
import { hashPassword, validatePasswordPolicy } from "./password";
import { generateToken, hashToken } from "./tokens";
import { checkThrottle, type ThrottleLimit } from "./throttle";
import type { Mailer } from "./mailer";
import { passwordChangedEmail, passwordResetEmail } from "./mailTemplates";
import {
  emailSchema,
  fieldValidationError,
  passwordPolicyMessage,
  resetPasswordSchema,
  toFieldErrors,
} from "./validation";
import {
  consumeToken,
  findUserByEmail,
  findUserById,
  insertEmailToken,
  invalidateUnusedTokens,
  markEmailVerified,
  peekToken,
  revokeUserSessions,
  setPasswordAndClearLock,
} from "./repo/emailTokenRepo";

export const RESET_TTL_MS = 3_600_000;
export const RESET_LIMITS = {
  ip: { max: 10, windowSec: 3600 } satisfies ThrottleLimit,
  email: { max: 5, windowSec: 3600 } satisfies ThrottleLimit,
};

const FAIL = (): { ok: false } => ({ ok: false });

/** Single-use; every failure mode (unknown, used, expired, wrong purpose) returns the same shape. */
export async function verifyEmail(
  db: Db,
  token: string,
  now: () => Date = () => new Date(),
): Promise<{ ok: boolean }> {
  if (typeof token !== "string" || token.length === 0 || token.length > 512) return FAIL();
  const at = now();
  return db.transaction(async (tx) => {
    const t = await consumeToken(tx, hashToken(token), "verify", at);
    if (!t) return FAIL();
    await markEmailVerified(tx, t.userId, at);
    return { ok: true };
  });
}

/** Always resolves identically; throttle errors do not depend on whether the account exists. */
export async function requestPasswordReset(
  db: Db,
  mailer: Mailer,
  email: string,
  ip: string,
  now: () => Date = () => new Date(),
): Promise<void> {
  const parsed = emailSchema.safeParse(email);
  // Malformed input answers like unknown input (no oracle), but still burns the ip throttle.
  await checkThrottle(db, `reset:ip:${ip}`, RESET_LIMITS.ip, now);
  if (!parsed.success) return;
  const normalized = parsed.data;
  await checkThrottle(db, `reset:email:${normalized}`, RESET_LIMITS.email, now);

  const user = await findUserByEmail(db, normalized);
  if (!user || user.status !== "active" || !user.emailVerifiedAt) return;

  const at = now();
  const { token, hash } = generateToken();
  await db.transaction(async (tx) => {
    await invalidateUnusedTokens(tx, user.id, "reset", at);
    await insertEmailToken(tx, {
      userId: user.id,
      purpose: "reset",
      tokenHash: hash,
      expiresAt: new Date(at.getTime() + RESET_TTL_MS),
    });
  });
  try {
    const link = `${env.APP_URL.replace(/\/+$/, "")}/reset-password?token=${encodeURIComponent(token)}`;
    await mailer.send({ to: user.email, ...passwordResetEmail(user.name, link) });
  } catch (err) {
    logger.error("reset mail failed", { err });
  }
}

/**
 * Invalid/expired/used/wrong-purpose token => `{ ok: false }`. A weak password throws
 * ValidationError BEFORE the token is consumed so the same link can be retried.
 * `mailer` (optional) receives the "password changed" notice.
 */
export async function resetPassword(
  db: Db,
  token: string,
  newPassword: string,
  now: () => Date = () => new Date(),
  mailer?: Mailer,
): Promise<{ ok: boolean }> {
  const parsed = resetPasswordSchema.safeParse({ token, password: newPassword });
  if (!parsed.success) {
    const f = toFieldErrors(parsed.error);
    // A malformed token is just an invalid token; only password problems are field errors.
    if (!f.password) return FAIL();
    throw fieldValidationError({ password: f.password });
  }
  const at = now();
  const tokenHash = hashToken(token);
  const peek = await peekToken(db, tokenHash, "reset", at);
  if (!peek) return FAIL();
  const user = await findUserById(db, peek.userId);
  if (!user) return FAIL();

  const policy = validatePasswordPolicy(newPassword, { email: user.email, name: user.name });
  if (!policy.ok) throw fieldValidationError({ password: passwordPolicyMessage(policy.reason) });

  const passwordHash = await hashPassword(newPassword);
  const done = await db.transaction(async (tx) => {
    const t = await consumeToken(tx, tokenHash, "reset", at);
    if (!t) return false;
    await setPasswordAndClearLock(tx, t.userId, passwordHash, at);
    await revokeUserSessions(tx, t.userId, at);
    return true;
  });
  if (!done) return FAIL();

  if (mailer) {
    try {
      await mailer.send({ to: user.email, ...passwordChangedEmail(user.name) });
    } catch (err) {
      logger.error("password changed mail failed", { err });
    }
  }
  return { ok: true };
}
