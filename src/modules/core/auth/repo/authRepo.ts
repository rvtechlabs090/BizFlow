import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { sessions, users } from "../../db/schema";

export type SessionKind = "tenant" | "platform";

export async function insertSession(
  db: Db,
  row: typeof sessions.$inferInsert,
): Promise<{ id: string }> {
  const [r] = await db.insert(sessions).values(row).returning({ id: sessions.id });
  return r!;
}

export async function findSessionByHash(db: Db, tokenHash: string) {
  const [r] = await db
    .select({
      sessionId: sessions.id,
      userId: sessions.userId,
      kind: sessions.kind,
      activeTenantId: sessions.activeTenantId,
      expiresAt: sessions.expiresAt,
      lastSeenAt: sessions.lastSeenAt,
      revokedAt: sessions.revokedAt,
      userStatus: users.status,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.tokenHash, tokenHash));
  return r ?? null;
}

export async function touchSession(db: Db, id: string, now: Date): Promise<void> {
  await db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, id));
}

export async function revokeSessionById(db: Db, id: string, now: Date): Promise<void> {
  await db
    .update(sessions)
    .set({ revokedAt: now })
    .where(and(eq(sessions.id, id), isNull(sessions.revokedAt)));
}

export async function revokeSessionsForUser(db: Db, userId: string, now: Date): Promise<void> {
  await db
    .update(sessions)
    .set({ revokedAt: now })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}

export async function setSessionActiveTenant(db: Db, id: string, tenantId: string): Promise<void> {
  await db.update(sessions).set({ activeTenantId: tenantId }).where(eq(sessions.id, id));
}

export async function findSessionUserId(db: Db, id: string): Promise<string | null> {
  const [r] = await db
    .select({ userId: sessions.userId })
    .from(sessions)
    .where(and(eq(sessions.id, id), isNull(sessions.revokedAt), eq(sessions.kind, "tenant")));
  return r?.userId ?? null;
}

export interface UserMembership {
  membershipId: string;
  tenantId: string;
  tenantName: string;
  tenantStatus: string;
  status: string;
}

/**
 * Cross-tenant membership lookup via the SECURITY DEFINER function `list_user_memberships`.
 * Must only ever be called with a password-verified or session-derived user id, never request input.
 */
export async function listUserMemberships(db: Db, userId: string): Promise<UserMembership[]> {
  const r = await db.execute<{
    membership_id: string;
    tenant_id: string;
    tenant_name: string;
    tenant_status: string;
    status: string;
  }>(sql`select * from list_user_memberships(${userId}::uuid)`);
  return r.rows.map((m) => ({
    membershipId: m.membership_id,
    tenantId: m.tenant_id,
    tenantName: m.tenant_name,
    tenantStatus: m.tenant_status,
    status: m.status,
  }));
}

export async function findUserByEmail(db: Db, email: string) {
  const [u] = await db.select().from(users).where(eq(users.email, email));
  return u ?? null;
}

/**
 * Atomically counts a failure; locks the account for `lockSec` once `threshold` is reached.
 * If a previous lock has expired, counting restarts from 1 and the stale lock is cleared.
 * The WHERE clause skips accounts that are currently locked, so a failure never extends a lock
 * (this also closes the check-then-update race to a no-op rather than an extension).
 *
 * Trade-off: an account lock is a brute-force defence that an attacker with many IPs can use to
 * lock a victim out. Mitigations: the lock is short (15 min), is not extended while locked, and
 * a correct password after expiry resets everything.
 */
export async function recordLoginFailure(
  db: Db,
  userId: string,
  now: Date,
  threshold: number,
  lockSec: number,
): Promise<void> {
  const n = now.toISOString();
  const until = new Date(now.getTime() + lockSec * 1000).toISOString();
  const expired = sql`(${users.lockedUntil} is not null and ${users.lockedUntil} <= ${n}::timestamptz)`;
  const next = sql`(case when ${expired} then 1 else ${users.failedLogins} + 1 end)`;
  await db
    .update(users)
    .set({
      failedLogins: next,
      lockedUntil: sql`case when ${next} >= ${threshold} then ${until}::timestamptz when ${expired} then null else ${users.lockedUntil} end`,
      updatedAt: now,
    })
    .where(
      and(
        eq(users.id, userId),
        sql`(${users.lockedUntil} is null or ${users.lockedUntil} <= ${n}::timestamptz)`,
      ),
    );
}

export async function recordLoginSuccess(
  db: Db,
  userId: string,
  now: Date,
  newPasswordHash?: string,
): Promise<void> {
  await db
    .update(users)
    .set({
      failedLogins: 0,
      lockedUntil: null,
      lastLoginAt: now,
      updatedAt: now,
      ...(newPasswordHash ? { passwordHash: newPasswordHash } : {}),
    })
    .where(eq(users.id, userId));
}

/** Atomic fixed-window counter upsert; returns the count and window start after this hit. */
export async function hitRateLimit(
  db: Db,
  key: string,
  now: Date,
  windowSec: number,
): Promise<{ count: number; windowStart: Date }> {
  const n = now.toISOString();
  const r = await db.execute<{ count: number; window_start: Date }>(sql`
    insert into rate_limits (key, window_start, count)
    values (${key}, ${n}::timestamptz, 1)
    on conflict (key) do update set
      window_start = case when rate_limits.window_start <= ${n}::timestamptz - make_interval(secs => ${windowSec}::double precision)
                          then ${n}::timestamptz else rate_limits.window_start end,
      count = case when rate_limits.window_start <= ${n}::timestamptz - make_interval(secs => ${windowSec}::double precision)
                   then 1 else rate_limits.count + 1 end,
      updated_at = ${n}::timestamptz
    returning count, window_start`);
  const row = r.rows[0]!;
  return { count: Number(row.count), windowStart: new Date(row.window_start) };
}
