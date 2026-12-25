import { and, asc, eq, ne, sql } from "drizzle-orm";
import type { Tx } from "@/modules/core";
import { leavePolicies, leaveTypes } from "../db/schema";

export type LeaveTypeRow = {
  id: string;
  name: string;
  code: string;
  paid: boolean;
  accrualMethod: "annual" | "prorated";
  annualDays: number;
  carryForwardMax: number;
  requiresDocumentAfterDays: number | null;
  halfDayAllowed: boolean;
  allowNegative: boolean;
  active: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
};

export type LeavePolicyRow = {
  id: string;
  leaveTypeId: string;
  employmentType: "permanent" | "contract" | "probation" | "intern" | "casual" | null;
  minTenureMonths: number;
  days: number;
};

type TypeDbRow = typeof leaveTypes.$inferSelect;
const toType = (r: TypeDbRow): LeaveTypeRow => ({
  id: r.id,
  name: r.name,
  code: r.code,
  paid: r.paid,
  accrualMethod: r.accrualMethod,
  annualDays: Number(r.annualDays),
  carryForwardMax: Number(r.carryForwardMax),
  requiresDocumentAfterDays: r.requiresDocumentAfterDays,
  halfDayAllowed: r.halfDayAllowed,
  allowNegative: r.allowNegative,
  active: r.active,
  sortOrder: r.sortOrder,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});
const toPolicy = (r: typeof leavePolicies.$inferSelect): LeavePolicyRow => ({
  id: r.id,
  leaveTypeId: r.leaveTypeId,
  employmentType: r.employmentType,
  minTenureMonths: r.minTenureMonths,
  days: Number(r.days),
});

/** Tenant-scoped (RLS): call inside `withTenant`. */
export async function listLeaveTypeRows(tx: Tx, includeInactive: boolean): Promise<LeaveTypeRow[]> {
  const rows = await tx
    .select()
    .from(leaveTypes)
    .where(includeInactive ? undefined : eq(leaveTypes.active, true))
    .orderBy(asc(leaveTypes.sortOrder), asc(sql`lower(${leaveTypes.name})`), asc(leaveTypes.id));
  return rows.map(toType);
}

export async function findLeaveTypeRow(tx: Tx, id: string): Promise<LeaveTypeRow | undefined> {
  const [r] = await tx.select().from(leaveTypes).where(eq(leaveTypes.id, id));
  return r && toType(r);
}

export async function leaveTypeCodeTaken(tx: Tx, code: string, exceptId?: string): Promise<boolean> {
  const c = sql`lower(${leaveTypes.code}) = lower(${code})`;
  const [r] = await tx
    .select({ id: leaveTypes.id })
    .from(leaveTypes)
    .where(exceptId ? and(c, ne(leaveTypes.id, exceptId)) : c)
    .limit(1);
  return !!r;
}

export async function insertLeaveTypeRow(
  tx: Tx,
  v: Omit<LeaveTypeRow, "id" | "active" | "createdAt" | "updatedAt"> & { tenantId: string },
): Promise<string> {
  const [r] = await tx
    .insert(leaveTypes)
    .values({
      ...v,
      annualDays: String(v.annualDays),
      carryForwardMax: String(v.carryForwardMax),
    })
    .returning({ id: leaveTypes.id });
  return r!.id;
}

export async function updateLeaveTypeRow(
  tx: Tx,
  id: string,
  patch: Partial<Omit<LeaveTypeRow, "id" | "code" | "createdAt" | "updatedAt">>,
): Promise<void> {
  const { annualDays, carryForwardMax, ...rest } = patch;
  await tx
    .update(leaveTypes)
    .set({
      ...rest,
      ...(annualDays !== undefined ? { annualDays: String(annualDays) } : {}),
      ...(carryForwardMax !== undefined ? { carryForwardMax: String(carryForwardMax) } : {}),
      updatedAt: new Date(),
    })
    .where(eq(leaveTypes.id, id));
}

export async function listPolicyRows(tx: Tx, leaveTypeId: string): Promise<LeavePolicyRow[]> {
  const rows = await tx
    .select()
    .from(leavePolicies)
    .where(eq(leavePolicies.leaveTypeId, leaveTypeId))
    .orderBy(asc(sql`coalesce(${leavePolicies.employmentType}, '')`), asc(leavePolicies.minTenureMonths), asc(leavePolicies.id));
  return rows.map(toPolicy);
}

export async function findPolicyRow(tx: Tx, id: string): Promise<LeavePolicyRow | undefined> {
  const [r] = await tx.select().from(leavePolicies).where(eq(leavePolicies.id, id));
  return r && toPolicy(r);
}

export async function findPolicyByRule(
  tx: Tx,
  leaveTypeId: string,
  employmentType: string | null,
  minTenureMonths: number,
): Promise<LeavePolicyRow | undefined> {
  const [r] = await tx
    .select()
    .from(leavePolicies)
    .where(
      and(
        eq(leavePolicies.leaveTypeId, leaveTypeId),
        sql`coalesce(${leavePolicies.employmentType}, '') = ${employmentType ?? ""}`,
        eq(leavePolicies.minTenureMonths, minTenureMonths),
      ),
    );
  return r && toPolicy(r);
}

export async function insertPolicyRow(
  tx: Tx,
  v: { tenantId: string; leaveTypeId: string; employmentType: LeavePolicyRow["employmentType"]; minTenureMonths: number; days: number },
): Promise<string> {
  const [r] = await tx
    .insert(leavePolicies)
    .values({ ...v, days: String(v.days) })
    .returning({ id: leavePolicies.id });
  return r!.id;
}

export async function updatePolicyDays(tx: Tx, id: string, days: number): Promise<void> {
  await tx.update(leavePolicies).set({ days: String(days), updatedAt: new Date() }).where(eq(leavePolicies.id, id));
}

export async function deletePolicyRow(tx: Tx, id: string): Promise<void> {
  await tx.delete(leavePolicies).where(eq(leavePolicies.id, id));
}
