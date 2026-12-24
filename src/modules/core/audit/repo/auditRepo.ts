import type { Db, Tx } from "../../db/client";
import { auditLogs, outboxEvents, platformAuditLogs } from "../../db/schema";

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
