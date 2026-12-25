import { sql } from "drizzle-orm";
import type { Tx } from "@/modules/core";

/** Serializes writers of one kind per tenant for the rest of the transaction. */
export async function lockTenantScope(tx: Tx, tenantId: string, key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${tenantId}:${key}`}, 0))`);
}
