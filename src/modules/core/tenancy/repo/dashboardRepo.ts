import { count, desc, eq } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { maskedActorName } from "../../audit/repo/auditRepo";
import type { Tx } from "../../db/client";
import {
  auditLogs,
  memberships,
  modules,
  plans,
  platformAdmins,
  subscriptions,
  tenants,
  users,
} from "../../db/schema";

/** Tenant-scoped reads: call inside `withTenant` (RLS filters the tenant tables). */
export async function countActiveMembers(tx: Tx): Promise<number> {
  const [r] = await tx
    .select({ n: count() })
    .from(memberships)
    .where(eq(memberships.status, "active"));
  return r?.n ?? 0;
}

export async function listModuleNames(tx: Tx): Promise<{ code: string; name: string }[]> {
  return tx.select({ code: modules.code, name: modules.name }).from(modules).orderBy(modules.code);
}

export async function findLatestSubscription(tx: Tx) {
  const [r] = await tx
    .select({
      status: subscriptions.status,
      trialEndsAt: subscriptions.trialEndsAt,
      periodEnd: subscriptions.periodEnd,
      planCode: plans.code,
      planName: plans.name,
    })
    .from(subscriptions)
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .orderBy(desc(subscriptions.createdAt), desc(subscriptions.id))
    .limit(1);
  return r;
}

/** Safe fields only: action, actor display name (platform admins masked) and timestamp (never before/after/ip). */
export async function listRecentAudit(tx: Tx, limit: number, onlyActorUserId?: string) {
  const where: SQL | undefined = onlyActorUserId ? eq(auditLogs.actorUserId, onlyActorUserId) : undefined;
  return tx
    .select({ action: auditLogs.action, actorName: maskedActorName(), at: auditLogs.at })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorUserId))
    .leftJoin(platformAdmins, eq(platformAdmins.userId, auditLogs.actorUserId))
    .where(where)
    .orderBy(desc(auditLogs.at), desc(auditLogs.id))
    .limit(limit);
}

export async function findTenantName(tx: Tx, tenantId: string): Promise<string | undefined> {
  const [r] = await tx
    .select({ name: tenants.name })
    .from(tenants)
    .where(eq(tenants.id, tenantId));
  return r?.name;
}

export async function findUserDisplay(tx: Tx, userId: string) {
  const [r] = await tx
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, userId));
  return r;
}
