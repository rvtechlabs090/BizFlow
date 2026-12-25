import { env } from "@/lib/env";
import type { Db } from "../db/client";
import { hashPassword, validatePasswordPolicy } from "./password";
import { generateToken, hashToken } from "./tokens";
import { checkIpThrottle, checkThrottle, type ThrottleLimit } from "./throttle";
import type { Mailer } from "./mailer";
import { sendDetached } from "./mailDispatch";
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
  lockUser,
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
    const u = await findUserById(tx, t.userId);
    if (!u || u.status !== "active") return FAIL();
    await markEmailVerified(tx, t.userId, at);
    return { ok: true };
  });
}

/**
 * Always resolves identically; throttle errors do not depend on whether the account exists.
 * The mail is sent detached (no SMTP wait). Residual timing difference: the known-user path does
 * a DB transaction (token write) that the no-op paths skip.
 *
 * Throttle trade-off: the per-email limit lets anyone exhaust a victim's reset quota for an hour
 * (they can still use an already-delivered link). Accepted to bound mail bombing.
 */
export async function requestPasswordReset(
  db: Db,
  mailer: Mailer,
  email: string,
  ip: string,
  now: () => Date = () => new Date(),
): Promise<void> {
  const at = now();
  const clock = () => at;
  const parsed = emailSchema.safeParse(email);
  // Malformed input answers like unknown input (no oracle), but still burns the ip throttle.
  await checkIpThrottle(db, "reset", ip, RESET_LIMITS.ip, clock);
  if (!parsed.success) return;
  const normalized = parsed.data;
  await checkThrottle(db, `reset:email:${normalized}`, RESET_LIMITS.email, clock);

  const found = await findUserByEmail(db, normalized);
  if (!found || found.status !== "active" || !found.emailVerifiedAt) return;

  const { token, hash } = generateToken();
  const user = await db.transaction(async (tx) => {
    // Row lock serializes concurrent requests so "invalidate older, insert newest" is consistent.
    const u = await lockUser(tx, found.id);
    if (!u || u.status !== "active" || !u.emailVerifiedAt) return null;
    await invalidateUnusedTokens(tx, u.id, "reset", at);
    await insertEmailToken(tx, {
      userId: u.id,
      purpose: "reset",
      tokenHash: hash,
      expiresAt: new Date(at.getTime() + RESET_TTL_MS),
    });
    return u;
  });
  if (!user) return;
  const link = `${env.APP_URL.replace(/\/+$/, "")}/reset-password?token=${encodeURIComponent(token)}`;
  sendDetached(mailer, { to: user.email, ...passwordResetEmail(user.name, link) }, "reset");
}

/**
 * Invalid/expired/used/wrong-purpose token => `{ ok: false }`. A weak password throws
 * ValidationError BEFORE the token is consumed so the same link can be retried.
 * `opts.mailer` receives the "password changed" notice (sent detached).
 */
export async function resetPassword(
  db: Db,
  token: string,
  newPassword: string,
  opts: { mailer: Mailer; now?: () => Date },
): Promise<{ ok: boolean }> {
  const { mailer } = opts;
  const now = opts.now ?? (() => new Date());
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
  if (!user || user.status !== "active") return FAIL();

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

  sendDetached(mailer, { to: user.email, ...passwordChangedEmail(user.name) }, "password-changed");
  return { ok: true };
}
