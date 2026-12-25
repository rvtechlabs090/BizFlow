import { sql } from "drizzle-orm";
import type { Tx } from "./client";

/** Raw `set_config('app.tenant_id', id, true)`; transaction-local. Callers must validate `id` (see tenancy/withTenant.ts). */
export async function applyTenantContext(tx: Tx, id: string): Promise<void> {
  await tx.execute(sql`select set_config('app.tenant_id', ${id}, true)`);
}
