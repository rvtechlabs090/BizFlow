import { eq } from "drizzle-orm";
import type { Tx } from "../../db/client";
import {
  branches,
  membershipRoles,
  memberships,
  planModules,
  plans,
  rolePermissions,
  roles,
  subscriptions,
  tenantModules,
  tenantProfiles,
  tenants,
  users,
} from "../../db/schema";
import type { Scope } from "../context";

export async function findActivePlan(tx: Tx, code: string) {
  const [plan] = await tx.select().from(plans).where(eq(plans.code, code));
  if (!plan || !plan.isActive) return undefined;
  const mods = await tx
    .select({ code: planModules.moduleCode })
    .from(planModules)
    .where(eq(planModules.planId, plan.id));
  return { id: plan.id, moduleCodes: mods.map((m) => m.code) };
}

export async function slugExists(tx: Tx, slug: string): Promise<boolean> {
  const rows = await tx
    .select({ id: tenants.id })
    .from(tenants)
    .where(eq(tenants.slug, slug));
  return rows.length > 0;
}

export async function insertTenant(
  tx: Tx,
  row: { name: string; slug: string },
): Promise<string> {
  const [t] = await tx
    .insert(tenants)
    .values({ ...row, status: "active" })
    .returning({ id: tenants.id });
  return t!.id;
}

export async function insertTenantProfile(tx: Tx, tenantId: string, legalName: string) {
  await tx.insert(tenantProfiles).values({ tenantId, legalName });
}

export async function insertHeadOffice(tx: Tx, tenantId: string) {
  await tx
    .insert(branches)
    .values({ tenantId, name: "Head Office", isHeadOffice: true });
}

/** Inserts one role with its permissions; returns the role id. */
export async function insertRole(
  tx: Tx,
  tenantId: string,
  role: {
    key: string;
    name: string;
    description: string;
    isSystem: boolean;
    permissions: readonly { code: string; scope: Scope }[];
  },
): Promise<string> {
  const [r] = await tx
    .insert(roles)
    .values({
      tenantId,
      key: role.key,
      name: role.name,
      description: role.description,
      isSystem: role.isSystem,
    })
    .returning({ id: roles.id });
  const roleId = r!.id;
  if (role.permissions.length > 0) {
    await tx.insert(rolePermissions).values(
      role.permissions.map((p) => ({
        tenantId,
        roleId,
        permissionCode: p.code,
        scope: p.scope,
      })),
    );
  }
  return roleId;
}

export async function insertOwnerMembership(
  tx: Tx,
  tenantId: string,
  userId: string,
  ownerRoleId: string,
): Promise<string> {
  const [m] = await tx
    .insert(memberships)
    .values({ tenantId, userId, status: "active" })
    .returning({ id: memberships.id });
  const membershipId = m!.id;
  await tx
    .insert(membershipRoles)
    .values({ tenantId, membershipId, roleId: ownerRoleId });
  return membershipId;
}

export async function insertTrialSubscription(
  tx: Tx,
  tenantId: string,
  planId: string,
  trialEndsAt: Date,
) {
  await tx
    .insert(subscriptions)
    .values({ tenantId, planId, status: "trial", trialEndsAt });
}

export async function insertTenantModules(
  tx: Tx,
  tenantId: string,
  moduleCodes: readonly string[],
) {
  await tx.insert(tenantModules).values(
    moduleCodes.map((moduleCode) => ({
      tenantId,
      moduleCode,
      enabled: true,
      enabledAt: new Date(),
    })),
  );
}

export async function findUserStatus(tx: Tx, userId: string): Promise<string | undefined> {
  const [u] = await tx.select({ status: users.status }).from(users).where(eq(users.id, userId));
  return u?.status;
}
