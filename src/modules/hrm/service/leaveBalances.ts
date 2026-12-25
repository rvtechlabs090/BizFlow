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
import { ACTIVE_STATUSES, findEmployee, findEmployeeInScope, tenantTimezone } from "../repo/employeeRepo";
import { listLeaveEmployees, lockEmployeeForLeave, pendingHalfDays, pendingHalfDaysByType } from "../repo/leaveRepo";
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

export async function entitlementFor(tx: Tx, employee: BalanceEmployee, type: LeaveTypeRow, year: number): Promise<number> {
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
 * changed) and returns it. Every creation path (apply, joiner handler, year opening) goes through here,
 * so `carried` is always the prior year's remaining (capped by the type's `carryForwardMax`) at the
 * moment of creation. Call inside the tenant transaction; writers hold `leave:<employeeId>`.
 *
 * RULING: carry is a snapshot of the prior-year remaining when the next-year row is created; later
 * changes to the prior year (e.g. late-December leave) are not reflected. HR corrects with `adjustBalance`.
 */
export async function ensureBalance(tx: Tx, tenantId: string, employee: BalanceEmployee, type: LeaveTypeRow, year: number): Promise<BalanceRow> {
  const existing = await findBalanceRow(tx, employee.id, type.id, year);
  if (existing) return existing;
  await createBalanceWithCarry(tx, tenantId, employee, type, year);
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

/** The half-day counters of last year's balance that carry forward: `min(max(remaining, 0), carryForwardMax)`. */
async function carryForwardFor(tx: Tx, employeeId: string, type: LeaveTypeRow, year: number): Promise<number> {
  if (type.carryForwardMax <= 0) return 0;
  const prev = await findBalanceRow(tx, employeeId, type.id, year - 1);
  if (!prev) return 0;
  const remaining = toHalf(prev.entitled) + toHalf(prev.carried) + toHalf(prev.adjusted) - toHalf(prev.taken);
  return fromHalf(Math.min(Math.max(remaining, 0), toHalf(type.carryForwardMax)));
}

/**
 * Creates the balance for `year` when missing, with last year's carry-forward (capped by the type's
 * `carryForwardMax`). Never changes an existing row. Callers hold `leave:<employeeId>`.
 * Returns the created row's figures, or null when it already existed.
 */
export async function createBalanceWithCarry(
  tx: Tx,
  tenantId: string,
  employee: BalanceEmployee,
  type: LeaveTypeRow,
  year: number,
): Promise<{ entitled: number; carried: number } | null> {
  if (await findBalanceRow(tx, employee.id, type.id, year)) return null;
  const entitled = await entitlementFor(tx, employee, type, year);
  const carried = await carryForwardFor(tx, employee.id, type, year);
  await insertBalanceIfMissing(tx, { tenantId, employeeId: employee.id, leaveTypeId: type.id, year, entitled, carried });
  return { entitled, carried };
}

/** `carryForwardNote` states the snapshot ruling so the UI can show it next to the preview. */
export type LeaveYearPreview = { year: number; employees: number; balancesToCreate: number; carryForwardTotal: number; carryForwardNote: string };
export const CARRY_FORWARD_NOTE =
  "Carry-forward is a snapshot of each employee's remaining days in the previous year, taken when the new year's balance is created. Later changes to the previous year are not reflected; correct them with a balance adjustment.";
/** Employees per transaction when opening a leave year (bounds the advisory locks one transaction holds). */
export const OPEN_YEAR_CHUNK = 100;
export type LeaveYearResult = { created: number; skippedExisting: number };

async function checkYearRequest(ctx: RequestContext, year: unknown): Promise<number> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, MANAGE);
  // Opening a leave year is a tenant-wide action: department/branch managers may not.
  if (ctx.permissions.get(MANAGE) !== "all") throw new ForbiddenError("PERMISSION_DENIED", "Permission denied");
  return parseOrThrow(balanceYearSchema, year);
}

function assertOpenableYear(year: number, today: string): void {
  const current = Number(today.slice(0, 4));
  if (year !== current && year !== current + 1) {
    throw new ConflictError("LEAVE_YEAR_RANGE", `Only ${current} or ${current + 1} can be opened`);
  }
}

/** Active/on-notice employees who have joined by the end of `year`. */
async function eligibleEmployees(tx: Tx, year: number) {
  return (await listLeaveEmployees(tx)).filter((e) => Number(e.joinedOn.slice(0, 4)) <= year);
}

/**
 * Read-only plan for opening `year`: how many balances would be created (active types x eligible
 * employees without one) and the total days carried in. Needs `hrm.leave.manage` at `all` scope.
 */
export async function previewLeaveYear(ctx: RequestContext, year: number, db: Db = getAppDb()): Promise<LeaveYearPreview> {
  const y = await checkYearRequest(ctx, year);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      assertOpenableYear(y, todayIn(await tenantTimezone(tx, ctx.tenantId)));
      const types = await listLeaveTypeRows(tx, false);
      const emps = await eligibleEmployees(tx, y);
      let balancesToCreate = 0;
      let carryHalf = 0;
      for (const e of emps) {
        for (const type of types) {
          if (await findBalanceRow(tx, e.id, type.id, y)) continue;
          balancesToCreate++;
          carryHalf += toHalf(await carryForwardFor(tx, e.id, type, y));
        }
      }
      return { year: y, employees: emps.length, balancesToCreate, carryForwardTotal: fromHalf(carryHalf), carryForwardNote: CARRY_FORWARD_NOTE };
    },
    db,
  );
}

/**
 * Opens `year`: creates every missing balance for active/on-notice employees x active types with the
 * capped carry-forward. Idempotent (existing rows, including adjusted/taken ones, are never touched).
 * Employees are processed in chunks of `OPEN_YEAR_CHUNK`, one transaction per chunk, each retaking the
 * lock order `employees` -> `leave-year:<year>` -> `leave:<employeeId>`; a partial run (failure between
 * chunks) leaves earlier chunks committed and re-running completes it. The current or next calendar
 * year only. One `leave_year.opened` audit row (counts only) per chunk that created anything.
 */
export async function openLeaveYear(
  ctx: RequestContext,
  year: number,
  db: Db = getAppDb(),
  opts: { chunkSize?: number; beforeChunk?: (index: number) => void | Promise<void> } = {},
): Promise<LeaveYearResult> {
  const y = await checkYearRequest(ctx, year);
  const size = Math.max(1, opts.chunkSize ?? OPEN_YEAR_CHUNK);
  const emps = await withTenant(
    ctx.tenantId,
    async (tx) => {
      assertOpenableYear(y, todayIn(await tenantTimezone(tx, ctx.tenantId)));
      return eligibleEmployees(tx, y);
    },
    db,
  );
  const total: LeaveYearResult = { created: 0, skippedExisting: 0 };
  for (let start = 0, index = 0; start < emps.length; start += size, index++) {
    const chunk = emps.slice(start, start + size);
    await opts.beforeChunk?.(index);
    const r = await withTenant(
      ctx.tenantId,
      async (tx) => {
        await lockTenantScope(tx, ctx.tenantId, "employees");
        await lockTenantScope(tx, ctx.tenantId, `leave-year:${y}`);
        const types = await listLeaveTypeRows(tx, false);
        let created = 0;
        let skippedExisting = 0;
        let carryHalf = 0;
        for (const e of chunk) {
          // Look first without a per-employee lock: employees that are already complete need none.
          const missing: LeaveTypeRow[] = [];
          for (const type of types) {
            if (await findBalanceRow(tx, e.id, type.id, y)) skippedExisting++;
            else missing.push(type);
          }
          if (missing.length === 0) continue;
          await lockTenantScope(tx, ctx.tenantId, leaveLockKey(e.id));
          const emp = await lockEmployeeForLeave(tx, e.id);
          if (!emp || !(ACTIVE_STATUSES as readonly string[]).includes(emp.status)) continue; // left since the list was read
          for (const type of missing) {
            const made = await createBalanceWithCarry(tx, ctx.tenantId, emp, type, y);
            if (made) {
              created++;
              carryHalf += toHalf(made.carried);
            } else skippedExisting++;
          }
        }
        if (created > 0) {
          await recordAudit(tx, ctx, {
            action: "leave_year.opened",
            entityType: "leave_year",
            entityId: String(y),
            after: { year: y, chunk: index, created, skippedExisting, carryForwardTotal: fromHalf(carryHalf) },
          });
        }
        return { created, skippedExisting };
      },
      db,
    );
    total.created += r.created;
    total.skippedExisting += r.skippedExisting;
  }
  return total;
}
