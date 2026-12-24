import { and, count, desc, eq, gte, lt, sql } from "drizzle-orm";
import type { Db, Tx } from "../../db/client";
import { auditLogs, outboxEvents, platformAuditLogs, users } from "../../db/schema";

export type AuditRow = typeof auditLogs.$inferInsert;
export type PlatformAuditRow = typeof platformAuditLogs.$inferInsert;

export async function insertAuditLog(tx: Tx, row: AuditRow): Promise<void> {
  await tx.insert(auditLogs).values(row);
}

export async function insertPlatformAuditLog(db: Db | Tx, row: PlatformAuditRow): Promise<void> {
  await db.insert(platformAuditLogs).values(row);
}

export async function insertOutboxEvent(
  tx: Tx,
  row: { tenantId: string; type: string; payload: unknown },
): Promise<void> {
  await tx.insert(outboxEvents).values(row);
}

export type AuditLogFilter = {
  action?: string;
  from?: Date;
  to?: Date;
  onlyActorUserId?: string;
};

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

function auditWhere(f: AuditLogFilter) {
  const conds = [];
  if (f.onlyActorUserId) conds.push(eq(auditLogs.actorUserId, f.onlyActorUserId));
  if (f.action) conds.push(sql`${auditLogs.action} ilike ${`%${escapeLike(f.action)}%`} escape '\\'`);
  if (f.from) conds.push(gte(auditLogs.at, f.from));
  if (f.to) conds.push(lt(auditLogs.at, f.to));
  return conds.length ? and(...conds) : undefined;
}

/** Tenant-scoped (RLS on audit_logs). `users` is global; only the display name is joined. */
export async function pageAuditLogs(
  tx: Tx,
  f: AuditLogFilter & { limit: number; offset: number },
) {
  const where = auditWhere(f);
  const [c] = await tx.select({ n: count() }).from(auditLogs).where(where);
  const rows = await tx
    .select({
      id: auditLogs.id,
      at: auditLogs.at,
      actorName: users.name,
      action: auditLogs.action,
      entityType: auditLogs.entityType,
      entityId: auditLogs.entityId,
      before: auditLogs.before,
      after: auditLogs.after,
    })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorUserId))
    .where(where)
    .orderBy(desc(auditLogs.at), desc(auditLogs.id))
    .limit(f.limit)
    .offset(f.offset);
  return { rows, total: c?.n ?? 0 };
}
