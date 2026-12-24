import { and, count, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { emailTokens, platformAdmins, tenants, users } from "../../db/schema";

export type PlatformRole = "super_admin" | "admin" | "support";

/** Role of an ACTIVE platform admin whose user is active, else null. */
export async function findActivePlatformRole(db: Db, userId: string): Promise<PlatformRole | null> {
  const [r] = await db
    .select({ role: platformAdmins.platformRole })
    .from(platformAdmins)
    .innerJoin(users, eq(users.id, platformAdmins.userId))
    .where(
      and(
        eq(platformAdmins.userId, userId),
        eq(platformAdmins.isActive, true),
        eq(users.status, "active"),
      ),
    );
  return r?.role ?? null;
}

/**
 * Creates a verified, active, password-less user + platform_admins row + a reset token in one
 * transaction. Returns null when the email is taken (nothing is modified).
 */
export async function insertPlatformAdminUser(
  db: Db,
  row: { email: string; name: string; role: PlatformRole; tokenHash: string; tokenExpiresAt: Date; now: Date },
): Promise<{ userId: string } | null> {
  return db.transaction(async (tx) => {
    const [u] = await tx
      .insert(users)
      .values({ email: row.email, name: row.name, emailVerifiedAt: row.now, passwordHash: null })
      .onConflictDoNothing({ target: users.email })
      .returning({ id: users.id });
    if (!u) return null;
    await tx.insert(platformAdmins).values({ userId: u.id, platformRole: row.role });
    await tx.insert(emailTokens).values({
      userId: u.id,
      purpose: "reset",
      tokenHash: row.tokenHash,
      expiresAt: row.tokenExpiresAt,
    });
    return { userId: u.id };
  });
}

export async function findTenantStatus(db: Db, tenantId: string): Promise<string | null> {
  const [r] = await db.select({ status: tenants.status }).from(tenants).where(eq(tenants.id, tenantId));
  return r?.status ?? null;
}

export async function countTenants(db: Db): Promise<number> {
  const [r] = await db.select({ n: count() }).from(tenants);
  return Number(r?.n ?? 0);
}

export async function listTenantPage(db: Db, limit: number, offset: number) {
  return db
    .select({
      id: tenants.id,
      name: tenants.name,
      slug: tenants.slug,
      status: tenants.status,
      createdAt: tenants.createdAt,
    })
    .from(tenants)
    .orderBy(desc(tenants.createdAt), tenants.id)
    .limit(limit)
    .offset(offset);
}

/** Aggregates only, via the SECURITY DEFINER `platform_tenant_stats` function (see 0004 migration). */
export async function tenantStats(
  db: Db,
  tenantIds: string[],
): Promise<Map<string, { planCode: string | null; memberCount: number }>> {
  if (tenantIds.length === 0) return new Map();
  const ids = sql.join(
    tenantIds.map((i) => sql`${i}`),
    sql`, `,
  );
  const r = await db.execute<{ tenant_id: string; plan_code: string | null; member_count: number }>(
    sql`select * from platform_tenant_stats(array[${ids}]::uuid[])`,
  );
  return new Map(
    r.rows.map((x) => [x.tenant_id, { planCode: x.plan_code, memberCount: Number(x.member_count) }]),
  );
}
