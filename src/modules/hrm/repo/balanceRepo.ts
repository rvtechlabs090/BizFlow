import { and, eq } from "drizzle-orm";
import type { Tx } from "@/modules/core";
import { leaveBalances } from "../db/schema";

/** A balance row with counters as JS numbers (multiples of 0.5). */
export type BalanceRow = {
  id: string;
  employeeId: string;
  leaveTypeId: string;
  year: number;
  entitled: number;
  carried: number;
  adjusted: number;
  taken: number;
};

const toRow = (r: typeof leaveBalances.$inferSelect): BalanceRow => ({
  id: r.id,
  employeeId: r.employeeId,
  leaveTypeId: r.leaveTypeId,
  year: r.year,
  entitled: Number(r.entitled),
  carried: Number(r.carried),
  adjusted: Number(r.adjusted),
  taken: Number(r.taken),
});

const key = (employeeId: string, leaveTypeId: string, year: number) =>
  and(eq(leaveBalances.employeeId, employeeId), eq(leaveBalances.leaveTypeId, leaveTypeId), eq(leaveBalances.year, year));

/** Tenant-scoped (RLS). */
export async function findBalanceRow(tx: Tx, employeeId: string, leaveTypeId: string, year: number): Promise<BalanceRow | undefined> {
  const [r] = await tx.select().from(leaveBalances).where(key(employeeId, leaveTypeId, year));
  return r && toRow(r);
}

/** Row lock on the balance. Callers hold `leave:<employeeId>` first. */
export async function findBalanceForUpdate(tx: Tx, employeeId: string, leaveTypeId: string, year: number): Promise<BalanceRow | undefined> {
  const [r] = await tx.select().from(leaveBalances).where(key(employeeId, leaveTypeId, year)).for("update");
  return r && toRow(r);
}

/** Inserts the balance unless it already exists (idempotent; a concurrent creator wins silently). */
export async function insertBalanceIfMissing(
  tx: Tx,
  v: { tenantId: string; employeeId: string; leaveTypeId: string; year: number; entitled: number; carried?: number },
): Promise<void> {
  await tx
    .insert(leaveBalances)
    .values({ ...v, entitled: String(v.entitled), carried: String(v.carried ?? 0) })
    .onConflictDoNothing({ target: [leaveBalances.tenantId, leaveBalances.employeeId, leaveBalances.leaveTypeId, leaveBalances.year] });
}

export async function listBalanceRows(tx: Tx, employeeId: string, year: number): Promise<BalanceRow[]> {
  const rows = await tx
    .select()
    .from(leaveBalances)
    .where(and(eq(leaveBalances.employeeId, employeeId), eq(leaveBalances.year, year)));
  return rows.map(toRow);
}

/** Sets `taken` (half-day integer arithmetic done by the caller). */
export async function setBalanceTaken(tx: Tx, id: string, taken: number): Promise<void> {
  await tx.update(leaveBalances).set({ taken: String(taken), updatedAt: new Date() }).where(eq(leaveBalances.id, id));
}

export async function setBalanceAdjusted(tx: Tx, id: string, adjusted: number): Promise<void> {
  await tx.update(leaveBalances).set({ adjusted: String(adjusted), updatedAt: new Date() }).where(eq(leaveBalances.id, id));
}
