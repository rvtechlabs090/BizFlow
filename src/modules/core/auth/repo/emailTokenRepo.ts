import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Db, Tx } from "../../db/client";
import { emailTokens, sessions, users } from "../../db/schema";

type Executor = Db | Tx;
export type TokenPurpose = "verify" | "reset";

export async function insertUser(
  ex: Executor,
  row: { email: string; name: string; passwordHash: string },
): Promise<{ id: string }> {
  const [r] = await ex.insert(users).values(row).returning({ id: users.id });
  return r!;
}

export async function findUserByEmail(ex: Executor, email: string) {
  const [u] = await ex.select().from(users).where(eq(users.email, email));
  return u ?? null;
}

export async function findUserById(ex: Executor, id: string) {
  const [u] = await ex.select().from(users).where(eq(users.id, id));
  return u ?? null;
}

export async function insertEmailToken(
  ex: Executor,
  row: { userId: string; purpose: TokenPurpose; tokenHash: string; expiresAt: Date },
): Promise<void> {
  await ex.insert(emailTokens).values(row);
}

/** Read-only peek (does not consume): owner of a live token of this purpose, or null. */
export async function peekToken(
  ex: Executor,
  tokenHash: string,
  purpose: TokenPurpose,
  now: Date,
): Promise<{ userId: string } | null> {
  const [r] = await ex
    .select({ userId: emailTokens.userId })
    .from(emailTokens)
    .where(
      and(
        eq(emailTokens.tokenHash, tokenHash),
        eq(emailTokens.purpose, purpose),
        isNull(emailTokens.usedAt),
        gt(emailTokens.expiresAt, now),
      ),
    );
  return r ?? null;
}

/** Atomic single-use consumption: at most one concurrent caller gets the row. */
export async function consumeToken(
  ex: Executor,
  tokenHash: string,
  purpose: TokenPurpose,
  now: Date,
): Promise<{ userId: string } | null> {
  const [r] = await ex
    .update(emailTokens)
    .set({ usedAt: now, updatedAt: now })
    .where(
      and(
        eq(emailTokens.tokenHash, tokenHash),
        eq(emailTokens.purpose, purpose),
        isNull(emailTokens.usedAt),
        gt(emailTokens.expiresAt, now),
      ),
    )
    .returning({ userId: emailTokens.userId });
  return r ?? null;
}

export async function invalidateUnusedTokens(
  ex: Executor,
  userId: string,
  purpose: TokenPurpose,
  now: Date,
): Promise<void> {
  await ex
    .update(emailTokens)
    .set({ usedAt: now, updatedAt: now })
    .where(
      and(
        eq(emailTokens.userId, userId),
        eq(emailTokens.purpose, purpose),
        isNull(emailTokens.usedAt),
      ),
    );
}

export async function markEmailVerified(ex: Executor, userId: string, now: Date): Promise<void> {
  await ex
    .update(users)
    .set({ emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, ${now.toISOString()}::timestamptz)`, updatedAt: now })
    .where(eq(users.id, userId));
}

export async function setPasswordAndClearLock(
  ex: Executor,
  userId: string,
  passwordHash: string,
  now: Date,
): Promise<void> {
  await ex
    .update(users)
    .set({ passwordHash, failedLogins: 0, lockedUntil: null, updatedAt: now })
    .where(eq(users.id, userId));
}

export async function revokeUserSessions(ex: Executor, userId: string, now: Date): Promise<void> {
  await ex
    .update(sessions)
    .set({ revokedAt: now })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}

/** Row lock on the user to serialize concurrent token issuance. */
export async function lockUser(ex: Executor, id: string) {
  const [u] = await ex.select().from(users).where(eq(users.id, id)).for("update");
  return u ?? null;
}

/**
 * Re-registration of a still-unverified account: replaces name/password hash. Returns null when the
 * account is verified (never modified by registration) or gone.
 */
export async function resetUnverifiedUser(
  ex: Executor,
  email: string,
  fields: { name: string; passwordHash: string },
  now: Date,
): Promise<{ id: string } | null> {
  const [r] = await ex
    .update(users)
    .set({ ...fields, failedLogins: 0, lockedUntil: null, updatedAt: now })
    .where(and(eq(users.email, email), isNull(users.emailVerifiedAt)))
    .returning({ id: users.id });
  return r ?? null;
}
