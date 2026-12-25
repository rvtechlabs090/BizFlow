import { z } from "zod";
import { getAppDb, type Db, type Tx } from "../db/client";
import { applyTenantContext } from "../db/tenantContext";

const tenantIdSchema = z.uuid();

/**
 * Sets the transaction-local `app.tenant_id` that row-level security policies read.
 * Must be called inside a transaction: `set_config(..., true)` is transaction-local, so the
 * context disappears at COMMIT/ROLLBACK and cannot leak to the next user of a pooled connection.
 * Validates the UUID first; calling it again switches the context for the rest of the transaction.
 */
export async function setTenantContext(
  tx: Tx,
  tenantId: string,
): Promise<void> {
  const id = tenantIdSchema.parse(tenantId);
  await applyTenantContext(tx, id);
}

/**
 * Runs `fn` in a transaction scoped to one tenant. Every tenant-table query made through `tx`
 * is filtered and checked by RLS. The tenant id must come from the session, never client input.
 * Throws (before touching the database) if `tenantId` is not a UUID.
 */
export async function withTenant<T>(
  tenantId: string,
  fn: (tx: Tx) => Promise<T>,
  db: Db = getAppDb(),
): Promise<T> {
  const id = tenantIdSchema.parse(tenantId);
  return db.transaction(async (tx) => {
    await setTenantContext(tx, id);
    return fn(tx);
  });
}
