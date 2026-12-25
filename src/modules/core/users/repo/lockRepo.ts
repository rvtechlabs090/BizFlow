import { sql } from "drizzle-orm";
import type { Tx } from "../../db/client";

/**
 * Transaction-scoped advisory lock on a string key (released at COMMIT/ROLLBACK). Used to make
 * check-then-write sequences race-safe (last-owner rule, plan limits, unique role names).
 * Keys are namespaced by tenant by the callers.
 */
export async function advisoryLock(tx: Tx, key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}
