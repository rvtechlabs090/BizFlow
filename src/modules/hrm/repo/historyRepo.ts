import { desc, eq } from "drizzle-orm";
import type { Tx } from "@/modules/core";
import { changeTypes, employmentHistory } from "../db/schema/lifecycle";

export type HistoryRow = typeof employmentHistory.$inferSelect;
export type ChangeType = (typeof changeTypes)[number];

export async function insertHistory(
  tx: Tx,
  row: {
    tenantId: string;
    employeeId: string;
    effectiveOn: string;
    changeType: ChangeType;
    from: unknown;
    to: unknown;
    note?: string | null;
    createdBy: string | null;
  },
): Promise<void> {
  await tx.insert(employmentHistory).values({
    tenantId: row.tenantId,
    employeeId: row.employeeId,
    effectiveOn: row.effectiveOn,
    changeType: row.changeType,
    from: row.from,
    to: row.to,
    note: row.note ?? null,
    createdBy: row.createdBy,
  });
}

/** Newest first (effective date, then insertion order; ids are time-ordered UUIDv7). */
export async function listHistoryRows(tx: Tx, employeeId: string): Promise<HistoryRow[]> {
  return tx
    .select()
    .from(employmentHistory)
    .where(eq(employmentHistory.employeeId, employeeId))
    .orderBy(desc(employmentHistory.effectiveOn), desc(employmentHistory.id));
}
