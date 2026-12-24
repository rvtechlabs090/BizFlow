import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import type { Db } from "../db/client";
import { hashPassword, validatePasswordPolicy } from "./password";
import { generateToken } from "./tokens";
import { checkThrottle, type ThrottleLimit } from "./throttle";
import type { Mailer } from "./mailer";
import { existingAccountEmail, verificationEmail } from "./mailTemplates";
import {
  fieldValidationError,
  parseOrThrow,
  passwordPolicyMessage,
  registerSchema,
} from "./validation";
import { findUserByEmail, insertEmailToken, insertUser } from "./repo/emailTokenRepo";

export const VERIFY_TTL_MS = 24 * 3_600_000;
export const REGISTER_LIMITS = {
  ip: { max: 10, windowSec: 3600 } satisfies ThrottleLimit,
  email: { max: 5, windowSec: 3600 } satisfies ThrottleLimit,
};

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | undefined;
  return (e?.cause?.code ?? e?.code) === "23505";
}

const url = (path: string, token?: string) =>
  `${env.APP_URL.replace(/\/+$/, "")}${path}${token ? `?token=${encodeURIComponent(token)}` : ""}`;

/**
 * Always resolves `{ ok: true }` for syntactically valid input, whether or not the email exists.
 * Invalid input (including weak passwords) throws ValidationError before any account lookup.
 */
export async function registerUser(
  db: Db,
  mailer: Mailer,
  input: { name: string; email: string; password: string; ip: string },
  now: () => Date = () => new Date(),
): Promise<{ ok: true }> {
  const data = parseOrThrow(registerSchema, input);
  const policy = validatePasswordPolicy(data.password, { email: data.email, name: data.name });
  if (!policy.ok) throw fieldValidationError({ password: passwordPolicyMessage(policy.reason) });

  await checkThrottle(db, `register:ip:${input.ip}`, REGISTER_LIMITS.ip, now);
  await checkThrottle(db, `register:email:${data.email}`, REGISTER_LIMITS.email, now);

  // Hashed in both paths so response time does not reveal whether the email exists.
  const passwordHash = await hashPassword(data.password);

  const { token, hash } = generateToken();
  let created: { id: string } | null = null;
  try {
    created = await db.transaction(async (tx) => {
      const u = await insertUser(tx, { email: data.email, name: data.name, passwordHash });
      await insertEmailToken(tx, {
        userId: u.id,
        purpose: "verify",
        tokenHash: hash,
        expiresAt: new Date(now().getTime() + VERIFY_TTL_MS),
      });
      return u;
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }

  try {
    if (created) {
      await mailer.send({ to: data.email, ...verificationEmail(data.name, url("/verify", token)) });
    } else {
      const existing = await findUserByEmail(db, data.email);
      await mailer.send({
        to: data.email,
        ...existingAccountEmail(existing?.name ?? data.name, url("/login")),
      });
    }
  } catch (err) {
    // Mail failure must not change the response (no enumeration via errors).
    logger.error("registration mail failed", { err });
  }
  return { ok: true };
}
