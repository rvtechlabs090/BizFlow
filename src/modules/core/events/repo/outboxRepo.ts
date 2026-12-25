import { eq, sql } from "drizzle-orm";
import type { Db, Tx } from "../../db/client";
import { outboxEvents, tenants } from "../../db/schema";

export type PendingEvent = { id: string; tenantId: string; type: string; payload: unknown };

/** `tenants` is a global table (no RLS), so this needs no tenant context. */
export async function listActiveTenantIds(db: Db): Promise<string[]> {
  const rows = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(eq(tenants.status, "active"))
    .orderBy(tenants.id);
  return rows.map((r) => r.id);
}

/**
 * Locks up to `limit` pending events of the current tenant context. `FOR UPDATE SKIP LOCKED` makes
 * concurrent consumers take disjoint events; the locks last until the surrounding transaction ends.
 */
export async function lockPendingEvents(
  tx: Tx,
  maxAttempts: number,
  limit: number,
  types: string[],
): Promise<PendingEvent[]> {
  if (types.length === 0) return [];
  const res = await tx.execute<{ id: string; tenant_id: string; type: string; payload: unknown }>(sql`
    select id, tenant_id, type, payload
    from outbox_events
    where processed_at is null and attempts < ${maxAttempts}
      and type = any(${sql.param(types)}::text[])
    order by created_at, id
    limit ${limit}
    for update skip locked
  `);
  return res.rows.map((r) => ({ id: r.id, tenantId: r.tenant_id, type: r.type, payload: r.payload }));
}

export async function markEventProcessed(tx: Tx, id: string): Promise<void> {
  await tx.update(outboxEvents).set({ processedAt: sql`now()` }).where(eq(outboxEvents.id, id));
}

/** Returns the new attempt count. */
export async function incrementAttempts(tx: Tx, id: string): Promise<number> {
  const [r] = await tx
    .update(outboxEvents)
    .set({ attempts: sql`${outboxEvents.attempts} + 1` })
    .where(eq(outboxEvents.id, id))
    .returning({ attempts: outboxEvents.attempts });
  return r?.attempts ?? 0;
}

/** Pending events of the current tenant whose type has no registered handler (left untouched). */
export async function countUnhandled(tx: Tx, types: string[]): Promise<number> {
  const res = await tx.execute<{ n: string }>(sql`
    select count(*)::text as n from outbox_events
    where processed_at is null and not (type = any(${sql.param(types)}::text[]))
  `);
  return Number(res.rows[0]?.n ?? 0);
}

/** Unprocessed events of the current tenant that ran out of attempts. */
export async function countPoisoned(tx: Tx, maxAttempts: number): Promise<number> {
  const res = await tx.execute<{ n: string }>(sql`
    select count(*)::text as n from outbox_events
    where processed_at is null and attempts >= ${maxAttempts}
  `);
  return Number(res.rows[0]?.n ?? 0);
}
