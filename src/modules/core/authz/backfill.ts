import type { Db } from "../db/client";
import type { PermissionGrant } from "./catalog";
import { roleTemplates } from "./roleTemplates";
import { backfillTenantRoles, listTenantIds } from "./repo/backfillRepo";

/** The grants in `wanted` whose permission code the role does not hold yet (any scope counts as held). */
export function missingGrants(
  existingCodes: Iterable<string>,
  wanted: readonly PermissionGrant[],
): PermissionGrant[] {
  const have = new Set(existingCodes);
  return wanted.filter((g) => !have.has(g.code)).map((g) => ({ code: g.code, scope: g.scope }));
}

export type BackfillReport = {
  tenants: number;
  /** Grants added (or that would be added in a dry run). */
  grants: number;
  rolesTouched: number;
  byRole: Record<string, number>;
};

/**
 * Adds the permission codes that start with `prefix` (default `hrm.`) which the role templates give
 * to a system role but EXISTING tenants' copies lack. Only roles whose key is a template key are
 * considered (custom roles are `custom_*` and are never touched); a code the role already holds, at
 * any scope, is left alone, so re-runs and tenant-edited roles are safe. `tenantIds` limits the run to those tenants. Run with the migrator role.
 */
export async function backfillRolePermissions(
  db: Db,
  opts: { dryRun?: boolean; prefix?: string; tenantIds?: readonly string[] } = {},
): Promise<BackfillReport> {
  const prefix = opts.prefix ?? "hrm.";
  const dryRun = opts.dryRun ?? false;
  const byKey = new Map(
    roleTemplates.map((t) => [t.key, t.permissions.filter((p) => p.code.startsWith(prefix))] as const),
  );
  const report: BackfillReport = { tenants: 0, grants: 0, rolesTouched: 0, byRole: {} };
  const only = opts.tenantIds ? new Set(opts.tenantIds) : null;
  for (const tenantId of await listTenantIds(db)) {
    if (only && !only.has(tenantId)) continue;
    report.tenants++;
    const added = await backfillTenantRoles(
      db,
      tenantId,
      [...byKey.keys()],
      (role) => missingGrants(role.codes, byKey.get(role.key) ?? []),
      dryRun,
    );
    for (const [key, grants] of added) {
      report.rolesTouched++;
      report.grants += grants.length;
      report.byRole[key] = (report.byRole[key] ?? 0) + grants.length;
    }
  }
  return report;
}
