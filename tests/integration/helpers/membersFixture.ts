import { eq } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { allPermissions } from "@/modules/core/authz/catalog";
import {
  auditLogs,
  membershipRoles,
  memberships,
  roles,
  users,
} from "@/modules/core/db/schema";
import { employees } from "@/modules/hrm/db/schema";
import { provisionTenant } from "@/modules/core/tenancy/provisioning";
import type { RequestContext, Scope } from "@/modules/core/tenancy/context";
import { asTenant, type TestDatabase } from "./db";

export const ALL_CODES = allPermissions.map((p) => p.code);

/** RequestContext built directly (permissions are explicit so tests control them exactly). */
export function ctxFor(
  p: { tenantId: string; userId: string; membershipId: string },
  codes: readonly string[] = ALL_CODES,
  scope: Scope = "all",
): RequestContext {
  return {
    ...p,
    permissions: new Map(codes.map((c) => [c, scope] as const)),
    enabledModules: new Set(["core"]),
    actingAsSupport: false,
    requestId: "req-test",
    ip: "10.9.9.9",
  };
}

export async function mkUser(t: TestDatabase, label: string, over: Partial<typeof users.$inferInsert> = {}) {
  const id = newId();
  await t.migratorDb
    .insert(users)
    .values({ id, email: `${label}-${id}@x.test`, name: label, passwordHash: "x", emailVerifiedAt: new Date(), ...over });
  return id;
}

export async function roleIdByKey(t: TestDatabase, tenantId: string, key: string): Promise<string> {
  return asTenant(t.migratorDb, tenantId, async (tx) => {
    const [r] = await tx.select().from(roles).where(eq(roles.key, key));
    return r!.id;
  });
}

/** Adds a member directly (bypassing the service) with the given role keys. */
export async function addMember(
  t: TestDatabase,
  tenantId: string,
  roleKeys: string[],
  status: "active" | "disabled" = "active",
  userOver: Partial<typeof users.$inferInsert> = {},
) {
  const userId = await mkUser(t, "member", userOver);
  const membershipId = newId();
  const roleIds = await Promise.all(roleKeys.map((k) => roleIdByKey(t, tenantId, k)));
  await asTenant(t.migratorDb, tenantId, async (tx) => {
    await tx.insert(memberships).values({ id: membershipId, tenantId, userId, status });
    for (const roleId of roleIds) {
      await tx.insert(membershipRoles).values({ tenantId, membershipId, roleId });
    }
  });
  return { userId, membershipId };
}

/** Provisions a tenant (Owner = a fresh user) and returns an all-permission owner context. */
export async function provision(t: TestDatabase, name = "Acme Traders") {
  const ownerUserId = await mkUser(t, "owner");
  const { tenantId, membershipId } = await provisionTenant(t.appDb, {
    name,
    ownerUserId,
    planCode: "starter",
    ip: "10.0.0.1",
  });
  return {
    tenantId,
    ownerUserId,
    ownerMembershipId: membershipId,
    ownerCtx: ctxFor({ tenantId, userId: ownerUserId, membershipId }),
  };
}

export async function auditRows(t: TestDatabase, tenantId: string, action: string) {
  return asTenant(t.migratorDb, tenantId, (tx) =>
    tx.select().from(auditLogs).where(eq(auditLogs.action, action)),
  );
}

/** Inserts a minimal real employee (migrator handle) and returns its id; needed now that employee links are FK-checked. */
export async function mkEmployee(t: TestDatabase, tenantId: string): Promise<string> {
  const id = newId();
  await asTenant(t.migratorDb, tenantId, (tx) =>
    tx.insert(employees).values({
      id,
      tenantId,
      employeeNo: `E-${id}`,
      firstName: "Test",
      lastName: "Employee",
      fullName: "Test Employee",
      employmentType: "permanent",
      joinedOn: "2026-01-01",
    }),
  );
  return id;
}
