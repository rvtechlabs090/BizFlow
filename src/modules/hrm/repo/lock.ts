import { sql } from "drizzle-orm";
import type { Tx } from "@/modules/core";

/**
 * The one per-tenant advisory-lock helper for hrm writers (keys: employees, departments, designations,
 * photo:<id>, leave-types, hrm-settings, leave:<employeeId>). Order when nesting: employees ->
 * departments/designations -> photo. `leave:<employeeId>` serialises every leave write of one employee
 * (apply, decide, cancel, adjust); if ever nested with `employees`, take `employees` first.
 */
export async function lockTenantScope(tx: Tx, tenantId: string, key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${key}`}, 0))`);
}
