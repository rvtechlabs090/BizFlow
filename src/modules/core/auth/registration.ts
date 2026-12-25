import { env } from "@/lib/env";
import type { Db } from "../db/client";
import { hashPassword, validatePasswordPolicy } from "./password";
import { generateToken } from "./tokens";
import { checkIpThrottle, checkThrottle, type ThrottleLimit } from "./throttle";
import type { Mailer } from "./mailer";
import { existingAccountEmail, verificationEmail } from "./mailTemplates";
import {
  fieldValidationError,
  parseOrThrow,
  passwordPolicyMessage,
  registerSchema,
} from "./validation";
import { sendDetached } from "./mailDispatch";
import {
  findUserByEmail,
  insertEmailToken,
  insertUser,
  invalidateUnusedTokens,
  resetUnverifiedUser,
  revokeUserSessions,
} from "./repo/emailTokenRepo";

export const VERIFY_TTL_MS = 24 * 3_600_000;
export const REGISTER_LIMITS = {
  ip: { max: 10, windowSec: 3600 } satisfies ThrottleLimit,
  email: { max: 5, windowSec: 3600 } satisfies ThrottleLimit,
};

const USERS_EMAIL_UNIQUE = "users_email_unique";

/** True only for a unique violation on the users.email constraint; other violations must surface. */
function isEmailUniqueViolation(err: unknown): boolean {
  const e = err as
    | { code?: unknown; constraint?: unknown; cause?: { code?: unknown; constraint?: unknown } }
    | undefined;
  const code = e?.cause?.code ?? e?.code;
  const constraint = e?.cause?.constraint ?? e?.constraint;
  return code === "23505" && constraint === USERS_EMAIL_UNIQUE;
}

const url = (path: string, token?: string) =>
  `${env.APP_URL.replace(/\/+$/, "")}${path}${token ? `?token=${encodeURIComponent(token)}` : ""}`;

/**
 * Always resolves `{ ok: true }` for syntactically valid input, whether or not the email exists.
 * Invalid input (including weak passwords) throws ValidationError before any account lookup.
 *
 * Existing UNVERIFIED account: password/name are replaced, older verify tokens invalidated, sessions
 * revoked and a fresh verification mail sent (defeats pre-registration hijack and dead ends).
 * Existing VERIFIED account: never modified; an "already registered" mail is sent instead.
 * Mail is sent detached so response time does not depend on the path taken.
 */
export async function registerUser(
  db: Db,
  mailer: Mailer,
  input: { name: string; email: string; password: string; ip: string },
  now: () => Date = () => new Date(),
): Promise<{ ok: true }> {
  const at = now();
  const clock = () => at;
  const data = parseOrThrow(registerSchema, input);
  const policy = validatePasswordPolicy(data.password, { email: data.email, name: data.name });
  if (!policy.ok) throw fieldValidationError({ password: passwordPolicyMessage(policy.reason) });

  await checkIpThrottle(db, "register", input.ip, REGISTER_LIMITS.ip, clock);
  await checkThrottle(db, `register:email:${data.email}`, REGISTER_LIMITS.email, clock);

  // Hashed in every path so response time does not reveal whether the email exists.
  const passwordHash = await hashPassword(data.password);
  const expiresAt = new Date(at.getTime() + VERIFY_TTL_MS);

  const issue = async (tx: Parameters<Parameters<Db["transaction"]>[0]>[0], userId: string) => {
    const { token, hash } = generateToken();
    await insertEmailToken(tx, { userId, purpose: "verify", tokenHash: hash, expiresAt });
    return token;
  };

  let verifyToken: string | null = null;
  try {
    verifyToken = await db.transaction(async (tx) => {
      const u = await insertUser(tx, { email: data.email, name: data.name, passwordHash });
      return issue(tx, u.id);
    });
  } catch (err) {
    if (!isEmailUniqueViolation(err)) throw err;
    verifyToken = await db.transaction(async (tx) => {
      const u = await resetUnverifiedUser(tx, data.email, { name: data.name, passwordHash }, at);
      if (!u) return null;
      await invalidateUnusedTokens(tx, u.id, "verify", at);
      await revokeUserSessions(tx, u.id, at);
      return issue(tx, u.id);
    });
  }

  if (verifyToken) {
    sendDetached(
      mailer,
      { to: data.email, ...verificationEmail(data.name, url("/verify", verifyToken)) },
      "verify",
    );
  } else {
    const existing = await findUserByEmail(db, data.email);
    sendDetached(
      mailer,
      { to: data.email, ...existingAccountEmail(existing?.name ?? data.name, url("/login")) },
      "existing-account",
    );
  }
  return { ok: true };
}
