import { desc, eq } from "drizzle-orm";
import type { Db, Tx } from "../../db/client";
import {
  membershipRoles,
  memberships,
  modules,
  rolePermissions,
  subscriptions,
  tenantModules,
  tenants,
} from "../../db/schema";
import type { Scope } from "../context";

/** Tenant-scoped reads: call inside `withTenant` (RLS filters every table here but `modules`). */
export async function findMembershipEmployeeId(tx: Tx, membershipId: string) {
  const [r] = await tx
    .select({ employeeId: memberships.employeeId })
    .from(memberships)
    .where(eq(memberships.id, membershipId));
  return r ? { employeeId: r.employeeId ?? undefined } : null;
}

export async function listMembershipGrants(
  tx: Tx,
  membershipId: string,
): Promise<{ code: string; scope: Scope }[]> {
  const rows = await tx
    .select({ code: rolePermissions.permissionCode, scope: rolePermissions.scope })
    .from(membershipRoles)
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, membershipRoles.roleId))
    .where(eq(membershipRoles.membershipId, membershipId));
  return rows;
}

export async function listEnabledModuleCodes(tx: Tx): Promise<string[]> {
  const rows = await tx
    .select({ code: tenantModules.moduleCode })
    .from(tenantModules)
    .where(eq(tenantModules.enabled, true));
  return rows.map((r) => r.code);
}

/** Global catalog (no RLS). */
export async function listModuleDependencies(tx: Tx): Promise<Map<string, string[]>> {
  const rows = await tx.select({ code: modules.code, dependsOn: modules.dependsOn }).from(modules);
  return new Map(rows.map((r) => [r.code, r.dependsOn]));
}

export async function findLatestSubscriptionStatus(tx: Tx): Promise<string | null> {
  const [r] = await tx
    .select({ status: subscriptions.status })
    .from(subscriptions)
    .orderBy(desc(subscriptions.createdAt), desc(subscriptions.id))
    .limit(1);
  return r?.status ?? null;
}

/** Global `tenants` row. */
export async function setTenantStatus(
  db: Db,
  tenantId: string,
  status: "active" | "suspended" | "closed",
): Promise<number> {
  const rows = await db
    .update(tenants)
    .set({ status, updatedAt: new Date() })
    .where(eq(tenants.id, tenantId))
    .returning({ id: tenants.id });
  return rows.length;
}
