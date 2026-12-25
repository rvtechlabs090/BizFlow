import { z } from "zod";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/errors";
import {
  assertModule,
  assertPermission,
  getAppDb,
  recordAudit,
  withTenant,
  type Db,
  type RequestContext,
  type Tx,
} from "@/modules/core";
import {
  findBalanceForUpdate,
  findBalanceRow,
  insertBalanceIfMissing,
  listBalanceRows,
  setBalanceAdjusted,
  type BalanceRow,
} from "../repo/balanceRepo";
import { findEmployee, findEmployeeInScope, tenantTimezone } from "../repo/employeeRepo";
import { pendingHalfDays, pendingHalfDaysByType } from "../repo/leaveRepo";
import { findLeaveTypeRow, listLeaveTypeRows, listPolicyRows, type LeaveTypeRow } from "../repo/leaveTypeRepo";
import { lockTenantScope } from "../repo/lock";
import { todayIn } from "./dates";
import { resolveEntitlement } from "./leaveTypes";
import { balanceAdjustSchema, balanceYearSchema, parseOrThrow } from "../validation/leaveSchemas";

const READ = "hrm.leave.read";
const APPLY = "hrm.leave.apply";
const MANAGE = "hrm.leave.manage";
/** `leave_balances.adjusted` is numeric(5,1); in half-day steps the largest total is 999.5. */
const MAX_ADJUSTED = 999.5;

/** Half-day integer helpers: all leave arithmetic is done on `days * 2` to stay exact. */
export const toHalf = (days: number): number => Math.round(days * 2);
export const fromHalf = (half: number): number => half / 2;

/** Lock key that serialises every leave write of one employee (applies, decisions, cancels, adjustments). */
export const leaveLockKey = (employeeId: string) => `leave:${employeeId}`;

export type BalanceEmployee = { id: string; employmentType: string; joinedOn: string };

/**
 * Entitlement for `year` (Q3/Q4): the resolved policy days; for `prorated` types in the joining year,
 * `entitlement * remainingMonths / 12` with `remainingMonths = 12 - (joinMonth - 1)`, rounded to the
 * nearest 0.5. Zero for a year before the employee joined.
 */
export function proratedEntitlement(
  employee: Pick<BalanceEmployee, "joinedOn">,
  type: Pick<LeaveTypeRow, "accrualMethod">,
  entitlement: number,
  year: number,
): number {
  const [jy, jm] = employee.joinedOn.split("-").map(Number) as [number, number];
  if (jy > year) return 0;
  if (type.accrualMethod !== "prorated" || jy < year) return entitlement;
  const remaining = 12 - (jm - 1);
  return Math.round(((entitlement * remaining) / 12) * 2) / 2;
}

async function entitlementFor(tx: Tx, employee: BalanceEmployee, type: LeaveTypeRow, year: number): Promise<number> {
  const policies = await listPolicyRows(tx, type.id);
  const full = resolveEntitlement(
    tx,
    { employmentType: employee.employmentType as Parameters<typeof resolveEntitlement>[1]["employmentType"], joinedOn: employee.joinedOn },
    type,
    policies,
    year,
  );
  return proratedEntitlement(employee, type, full, year);
}

/**
 * Creates the (employee, type, year) balance if missing (lazy, idempotent: an existing row is never
 * changed) and returns it. Call inside the tenant transaction; writers hold `leave:<employeeId>`.
 */
export async function ensureBalance(tx: Tx, tenantId: string, employee: BalanceEmployee, type: LeaveTypeRow, year: number): Promise<BalanceRow> {
  const existing = await findBalanceRow(tx, employee.id, type.id, year);
  if (existing) return existing;
  const entitled = await entitlementFor(tx, employee, type, year);
  await insertBalanceIfMissing(tx, { tenantId, employeeId: employee.id, leaveTypeId: type.id, year, entitled });
  return (await findBalanceRow(tx, employee.id, type.id, year))!;
}

/** Same as `ensureBalance` but returns the row locked `FOR UPDATE`. */
export async function ensureBalanceForUpdate(
  tx: Tx,
  tenantId: string,
  employee: BalanceEmployee,
  type: LeaveTypeRow,
  year: number,
): Promise<BalanceRow> {
  await ensureBalance(tx, tenantId, employee, type, year);
  return (await findBalanceForUpdate(tx, employee.id, type.id, year))!;
}

/** `entitled + carried + adjusted - taken - pending`, in half-days. */
export const availableHalf = (b: Pick<BalanceRow, "entitled" | "carried" | "adjusted" | "taken">, pendingHalf: number): number =>
  toHalf(b.entitled) + toHalf(b.carried) + toHalf(b.adjusted) - toHalf(b.taken) - pendingHalf;

/** Available half-days for a balance, counting the employee's pending requests of that type/year. */
export async function availableHalfFor(tx: Tx, b: BalanceRow, exceptRequestId?: string): Promise<number> {
  return availableHalf(b, await pendingHalfDays(tx, b.employeeId, b.leaveTypeId, b.year, exceptRequestId));
}

/** Unpaid or allow-negative types may go below zero. */
export const balanceUnlimited = (type: Pick<LeaveTypeRow, "paid" | "allowNegative">) => !type.paid || type.allowNegative;

export type LeaveBalance = {
  leaveTypeId: string;
  leaveTypeCode: string;
  leaveTypeName: string;
  paid: boolean;
  allowNegative: boolean;
  year: number;
  entitled: number;
  carried: number;
  adjusted: number;
  taken: number;
  pending: number;
  available: number;
};

const asEmployeeId = (id: string) => {
  if (!z.uuid().safeParse(id).success) throw new NotFoundError("Employee not found");
};
const asTypeId = (id: string) => {
  if (!z.uuid().safeParse(id).success) throw new NotFoundError("Leave type not found");
};

/**
 * Balances of one employee for `year`: every active type plus inactive types that already have a balance.
 * Read-only: a missing balance is shown as it would be created (nothing is written).
 */
async function balancesOf(tx: Tx, employee: BalanceEmployee, year: number): Promise<LeaveBalance[]> {
  // Sequential: one transaction is one connection.
  const types = await listLeaveTypeRows(tx, true);
  const rows = await listBalanceRows(tx, employee.id, year);
  const pending = await pendingHalfDaysByType(tx, employee.id, year);
  const byType = new Map(rows.map((r) => [r.leaveTypeId, r]));
  const out: LeaveBalance[] = [];
  for (const type of types) {
    const row = byType.get(type.id);
    if (!row && !type.active) continue;
    const b = row ?? { entitled: await entitlementFor(tx, employee, type, year), carried: 0, adjusted: 0, taken: 0 };
    const p = pending.get(type.id) ?? 0;
    out.push({
      leaveTypeId: type.id,
      leaveTypeCode: type.code,
      leaveTypeName: type.name,
      paid: type.paid,
      allowNegative: type.allowNegative,
      year,
      entitled: b.entitled,
      carried: b.carried,
      adjusted: b.adjusted,
      taken: b.taken,
      pending: fromHalf(p),
      available: fromHalf(availableHalf(b, p)),
    });
  }
  return out;
}

async function resolveYear(tx: Tx, tenantId: string, year: number | undefined): Promise<number> {
  if (year !== undefined) return parseOrThrow(balanceYearSchema, year);
  return Number(todayIn(await tenantTimezone(tx, tenantId)).slice(0, 4));
}

/** The caller's own balances. Needs `hrm.leave.apply` or `hrm.leave.read`; a login without an employee record gets []. */
export async function getMyBalances(ctx: RequestContext, year?: number, db: Db = getAppDb()): Promise<LeaveBalance[]> {
  assertModule(ctx, "hrm");
  if (!ctx.permissions.has(APPLY) && !ctx.permissions.has(READ)) throw new ForbiddenError("PERMISSION_DENIED", "Permission denied");
  if (year !== undefined) parseOrThrow(balanceYearSchema, year);
  const employeeId = ctx.employeeId;
  if (!employeeId) return [];
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const y = await resolveYear(tx, ctx.tenantId, year);
      const emp = await findEmployee(tx, employeeId);
      if (!emp) return [];
      return balancesOf(tx, emp, y);
    },
    db,
  );
}

/** Needs `hrm.leave.read` with scope over the employee; otherwise (or another tenant's id) `NotFoundError`. */
export async function getEmployeeBalances(
  ctx: RequestContext,
  employeeId: string,
  year?: number,
  db: Db = getAppDb(),
): Promise<LeaveBalance[]> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, READ);
  asEmployeeId(employeeId);
  if (year !== undefined) parseOrThrow(balanceYearSchema, year);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const emp = await findEmployeeInScope(tx, ctx, READ, employeeId);
      if (!emp) throw new NotFoundError("Employee not found");
      return balancesOf(tx, emp, await resolveYear(tx, ctx.tenantId, year));
    },
    db,
  );
}

/**
 * Needs `hrm.leave.manage` with scope over the employee (else `NotFoundError`). Adds `delta` (non-zero,
 * steps of 0.5) to the balance's `adjusted` counter; a note is required. Audited with before/after and the note.
 */
export async function adjustBalance(
  ctx: RequestContext,
  employeeId: string,
  leaveTypeId: string,
  year: number,
  delta: number,
  note: string,
  db: Db = getAppDb(),
): Promise<LeaveBalance> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, MANAGE);
  asEmployeeId(employeeId);
  asTypeId(leaveTypeId);
  const data = parseOrThrow(balanceAdjustSchema, { year, delta, note });
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const emp = await findEmployeeInScope(tx, ctx, MANAGE, employeeId);
      if (!emp) throw new NotFoundError("Employee not found");
      const type = await findLeaveTypeRow(tx, leaveTypeId);
      if (!type) throw new NotFoundError("Leave type not found");
      await lockTenantScope(tx, ctx.tenantId, leaveLockKey(employeeId));
      const b = await ensureBalanceForUpdate(tx, ctx.tenantId, emp, type, data.year);
      const adjustedHalf = toHalf(b.adjusted) + toHalf(data.delta);
      if (Math.abs(adjustedHalf) > toHalf(MAX_ADJUSTED)) {
        throw new ConflictError("LEAVE_ADJUSTMENT_RANGE", `The total adjustment must stay between -${MAX_ADJUSTED} and ${MAX_ADJUSTED} days`);
      }
      const adjusted = fromHalf(adjustedHalf);
      await setBalanceAdjusted(tx, b.id, adjusted);
      await recordAudit(tx, ctx, {
        action: "leave_balance.adjusted",
        entityType: "leave_balance",
        entityId: b.id,
        before: { employeeId, leaveTypeId, year: data.year, adjusted: b.adjusted },
        after: { employeeId, leaveTypeId, year: data.year, adjusted, delta: data.delta, note: data.note },
      });
      const after = (await balancesOf(tx, emp, data.year)).find((x) => x.leaveTypeId === leaveTypeId)!;
      return after;
    },
    db,
  );
}
