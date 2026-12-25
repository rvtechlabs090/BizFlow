import { logger } from "@/lib/logger";
import type { Db } from "../db/client";
import { dummyVerify as realDummyVerify, needsRehash, hashPassword, verifyPassword } from "./password";
import { normalizeEmail } from "./normalizeEmail";
import { createSession, type SessionKind } from "./session";
import { findActivePlatformRole } from "../tenancy/repo/platformRepo";
import { checkIpThrottle, checkThrottle, type ThrottleLimit } from "./throttle";
import {
  findUserByEmail,
  listUserMemberships,
  recordLoginFailure,
  recordLoginSuccess,
} from "./repo/authRepo";

export const LOGIN_LIMITS = {
  ip: { max: 30, windowSec: 900 } satisfies ThrottleLimit,
  // 20, not 10: must exceed LOCK_THRESHOLD so the lock (not the throttle) answers the 11th attempt.
  acct: { max: 20, windowSec: 900 } satisfies ThrottleLimit,
};
export const MAX_EMAIL_LENGTH = 320;
export const LOCK_THRESHOLD = 10;
export const LOCK_SECONDS = 15 * 60;

export interface LoginDeps {
  now?: () => Date;
  dummyVerify?: () => Promise<void>;
  limits?: { ip: ThrottleLimit; acct: ThrottleLimit };
  /**
   * Kind of session to open (default "tenant"). "platform" additionally requires an active
   * platform_admins row: anything else is the same generic `{ ok: false }` as a wrong password,
   * and the result carries no memberships and a session with no active tenant.
   */
  sessionKind?: SessionKind;
}

export type LoginResult =
  | {
      ok: true;
      token: string;
      memberships: { membershipId: string; tenantId: string; tenantName: string }[];
    }
  | { ok: false };

const FAIL: LoginResult = { ok: false };

/**
 * Generic failure ({ ok: false }) for unknown email, wrong password, unverified, disabled or locked.
 * RateLimitedError from throttling propagates (callers map it to 429); throttle keys are per attempted
 * email whether or not it exists, so it reveals nothing about accounts.
 */
export async function login(
  db: Db,
  input: { email: string; password: string; ip: string; userAgent: string },
  deps: LoginDeps = {},
): Promise<LoginResult> {
  const now = deps.now ?? (() => new Date());
  const limits = deps.limits ?? LOGIN_LIMITS;
  const email = normalizeEmail(input.email);

  await checkIpThrottle(db, "login", input.ip, limits.ip, now);
  if (email.length > MAX_EMAIL_LENGTH) return FAIL; // generic failure, after the IP throttle
  await checkThrottle(db, `login:acct:${email}`, limits.acct, now);

  const user = await findUserByEmail(db, email);
  if (!user || !user.passwordHash) {
    await (deps.dummyVerify ?? realDummyVerify)();
    return FAIL;
  }

  const at = now();
  const locked = user.lockedUntil !== null && user.lockedUntil.getTime() > at.getTime();
  const valid = await verifyPassword(user.passwordHash, input.password);
  if (locked || !valid || !user.emailVerifiedAt || user.status !== "active") {
    // Bounded TOCTOU: the UPDATE itself skips currently-locked rows, so concurrent attempts can
    // only add failures, never extend a lock; total attempts are capped by the account throttle.
    if (!locked && !valid) {
      await recordLoginFailure(db, user.id, at, LOCK_THRESHOLD, LOCK_SECONDS);
    }
    logger.warn("login failed", { ip: input.ip });
    return FAIL;
  }

  const kind = deps.sessionKind ?? "tenant";
  if (kind === "platform" && !(await findActivePlatformRole(db, user.id))) {
    logger.warn("login failed", { ip: input.ip });
    return FAIL;
  }

  await recordLoginSuccess(
    db,
    user.id,
    at,
    needsRehash(user.passwordHash) ? await hashPassword(input.password) : undefined,
  );

  // user.id is password-verified here.
  const usable =
    kind === "platform"
      ? []
      : (await listUserMemberships(db, user.id)).filter(
          (m) => m.status === "active" && m.tenantStatus === "active",
        );
  const { token } = await createSession(
    db,
    {
      userId: user.id,
      tenantId: usable.length === 1 ? usable[0]!.tenantId : null,
      kind,
      ip: input.ip,
      userAgent: input.userAgent,
    },
    now,
  );
  return {
    ok: true,
    token,
    memberships: usable.map((m) => ({
      membershipId: m.membershipId,
      tenantId: m.tenantId,
      tenantName: m.tenantName,
    })),
  };
}
