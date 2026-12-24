import { and, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "../../db/client";
import { rolePermissions, roles } from "../../db/schema";
import type { Scope } from "../../tenancy/context";

export type Grant = { code: string; scope: Scope };
export type RoleRow = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  isSystem: boolean;
};

/** All reads/writes here must run inside `withTenant` (RLS scopes every table). */
export async function listRolesWithGrants(tx: Tx): Promise<(RoleRow & { permissions: Grant[] })[]> {
  const rs = await tx
    .select({
      id: roles.id,
      key: roles.key,
      name: roles.name,
      description: roles.description,
      isSystem: roles.isSystem,
    })
    .from(roles)
    .orderBy(roles.createdAt, roles.id);
  const gs = await tx
    .select({
      roleId: rolePermissions.roleId,
      code: rolePermissions.permissionCode,
      scope: rolePermissions.scope,
    })
    .from(rolePermissions)
    .orderBy(rolePermissions.permissionCode);
  const byRole = new Map<string, Grant[]>();
  for (const g of gs) {
    const list = byRole.get(g.roleId) ?? [];
    list.push({ code: g.code, scope: g.scope });
    byRole.set(g.roleId, list);
  }
  return rs.map((r) => ({ ...r, permissions: byRole.get(r.id) ?? [] }));
}

export async function findRole(tx: Tx, roleId: string): Promise<RoleRow | null> {
  const [r] = await tx
    .select({
      id: roles.id,
      key: roles.key,
      name: roles.name,
      description: roles.description,
      isSystem: roles.isSystem,
    })
    .from(roles)
    .where(eq(roles.id, roleId));
  return r ?? null;
}

/** The subset of `ids` that are roles of the current tenant (key included for owner checks). */
export async function findRolesByIds(tx: Tx, ids: string[]): Promise<{ id: string; key: string; isSystem: boolean }[]> {
  if (ids.length === 0) return [];
  return tx
    .select({ id: roles.id, key: roles.key, isSystem: roles.isSystem })
    .from(roles)
    .where(inArray(roles.id, ids));
}

export async function roleNameExists(tx: Tx, name: string): Promise<boolean> {
  const rows = await tx
    .select({ id: roles.id })
    .from(roles)
    .where(sql`lower(${roles.name}) = lower(${name})`)
    .limit(1);
  return rows.length > 0;
}

export async function insertRole(
  tx: Tx,
  row: { tenantId: string; key: string; name: string },
): Promise<string> {
  const [r] = await tx.insert(roles).values(row).returning({ id: roles.id });
  return r!.id;
}

export async function listRoleGrants(tx: Tx, roleId: string): Promise<Grant[]> {
  const rows = await tx
    .select({ code: rolePermissions.permissionCode, scope: rolePermissions.scope })
    .from(rolePermissions)
    .where(eq(rolePermissions.roleId, roleId))
    .orderBy(rolePermissions.permissionCode);
  return rows;
}

/** Replaces the whole grant set of a role (caller runs this in one transaction). */
export async function replaceRoleGrants(
  tx: Tx,
  tenantId: string,
  roleId: string,
  grants: readonly Grant[],
): Promise<void> {
  await tx
    .delete(rolePermissions)
    .where(and(eq(rolePermissions.tenantId, tenantId), eq(rolePermissions.roleId, roleId)));
  if (grants.length === 0) return;
  await tx.insert(rolePermissions).values(
    grants.map((g) => ({ tenantId, roleId, permissionCode: g.code, scope: g.scope })),
  );
}

/** Union of grants of the given roles (current tenant). */
export async function listGrantsForRoles(tx: Tx, roleIds: string[]): Promise<Grant[]> {
  if (roleIds.length === 0) return [];
  const rows = await tx
    .select({ code: rolePermissions.permissionCode, scope: rolePermissions.scope })
    .from(rolePermissions)
    .where(inArray(rolePermissions.roleId, roleIds));
  return rows;
}
