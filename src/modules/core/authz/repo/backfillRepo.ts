import { and, eq, inArray } from "drizzle-orm";
import { tenants } from "../../db/schema";
import { rolePermissions, roles } from "../../db/schema";
import type { Db } from "../../db/client";
import { setTenantContext } from "../../tenancy/withTenant";
import type { PermissionGrant } from "../catalog";

export type RoleWithCodes = { roleId: string; key: string; codes: string[] };

/** All tenant ids (the `tenants` table is global, not RLS-protected). */
export async function listTenantIds(db: Db): Promise<string[]> {
  const rows = await db.select({ id: tenants.id }).from(tenants);
  return rows.map((r) => r.id);
}

/**
 * For one tenant, in one transaction under its tenant context: loads the roles whose key is in
 * `roleKeys`, asks `plan` which grants each is missing, and (unless `dryRun`) inserts them.
 * `onConflictDoNothing` keeps concurrent runs safe. Returns the grants per role key.
 */
export async function backfillTenantRoles(
  db: Db,
  tenantId: string,
  roleKeys: readonly string[],
  plan: (role: RoleWithCodes) => PermissionGrant[],
  dryRun: boolean,
): Promise<Map<string, PermissionGrant[]>> {
  return db.transaction(async (tx) => {
    await setTenantContext(tx, tenantId);
    const roleRows = await tx
      .select({ id: roles.id, key: roles.key })
      .from(roles)
      .where(and(eq(roles.tenantId, tenantId), inArray(roles.key, [...roleKeys])));
    const out = new Map<string, PermissionGrant[]>();
    if (roleRows.length === 0) return out;
    const existing = await tx
      .select({ roleId: rolePermissions.roleId, code: rolePermissions.permissionCode })
      .from(rolePermissions)
      .where(inArray(rolePermissions.roleId, roleRows.map((r) => r.id)));
    for (const role of roleRows) {
      const codes = existing.filter((e) => e.roleId === role.id).map((e) => e.code);
      const missing = plan({ roleId: role.id, key: role.key, codes });
      if (missing.length === 0) continue;
      out.set(role.key, missing);
      if (!dryRun) {
        await tx
          .insert(rolePermissions)
          .values(missing.map((g) => ({ tenantId, roleId: role.id, permissionCode: g.code, scope: g.scope })))
          .onConflictDoNothing();
      }
    }
    return out;
  });
}
