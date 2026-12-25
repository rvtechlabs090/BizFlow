import { and, asc, count, desc, eq, gte, inArray, lte, ne, sql, type SQL } from "drizzle-orm";
import { scopeFilterFor, type RequestContext, type Tx } from "@/modules/core";
import { employees, leaveRequests, leaveTypes } from "../db/schema";
import { ACTIVE_STATUSES } from "./employeeRepo";

type DbRequest = typeof leaveRequests.$inferSelect;
export type LeaveStatus = DbRequest["status"];
export type HalfDayPart = "first" | "second";

/** A leave request row; `days` as a JS number (multiples of 0.5). */
export type LeaveRequestRow = Omit<DbRequest, "days" | "tenantId"> & { days: number };

/** A request with the applicant's name/number and the leave type (never any sensitive employee field). */
export type LeaveRequestView = LeaveRequestRow & {
  employeeNo: string;
  employeeName: string;
  departmentId: string | null;
  leaveTypeCode: string;
  leaveTypeName: string;
};

const toRow = (r: DbRequest): LeaveRequestRow => ({
  id: r.id,
  employeeId: r.employeeId,
  leaveTypeId: r.leaveTypeId,
  fromDate: r.fromDate,
  toDate: r.toDate,
  halfDayPart: r.halfDayPart,
  days: Number(r.days),
  reason: r.reason,
  status: r.status,
  decidedBy: r.decidedBy,
  decidedAt: r.decidedAt,
  decisionNote: r.decisionNote,
  cancelledBy: r.cancelledBy,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

const viewSelection = {
  id: leaveRequests.id,
  employeeId: leaveRequests.employeeId,
  leaveTypeId: leaveRequests.leaveTypeId,
  fromDate: leaveRequests.fromDate,
  toDate: leaveRequests.toDate,
  halfDayPart: leaveRequests.halfDayPart,
  days: leaveRequests.days,
  reason: leaveRequests.reason,
  status: leaveRequests.status,
  decidedBy: leaveRequests.decidedBy,
  decidedAt: leaveRequests.decidedAt,
  decisionNote: leaveRequests.decisionNote,
  cancelledBy: leaveRequests.cancelledBy,
  createdAt: leaveRequests.createdAt,
  updatedAt: leaveRequests.updatedAt,
  employeeNo: employees.employeeNo,
  employeeName: employees.fullName,
  departmentId: employees.departmentId,
  leaveTypeCode: leaveTypes.code,
  leaveTypeName: leaveTypes.name,
};
type ViewDbRow = Omit<LeaveRequestView, "days"> & { days: string };
const toView = (r: ViewDbRow): LeaveRequestView => ({ ...r, days: Number(r.days) });

/** Row filter on the applicant (employees table) for the caller's scope on `code`. Fails closed. */
export const employeeScopeWhere = (ctx: RequestContext, code: string): SQL | undefined =>
  scopeFilterFor(ctx, code, { employeeId: employees.id, departmentId: employees.departmentId, branchId: employees.branchId });

/** Row filter for exactly one applicant (the caller's own record). */
export const ownEmployeeWhere = (employeeId: string): SQL => eq(employees.id, employeeId);

/** Tenant-scoped (RLS). No lock. */
export async function findRequestRow(tx: Tx, id: string): Promise<LeaveRequestRow | undefined> {
  const [r] = await tx.select().from(leaveRequests).where(eq(leaveRequests.id, id));
  return r && toRow(r);
}

/** Re-reads the request under a row lock. Callers hold `leave:<employeeId>` first. */
export async function findRequestForUpdate(tx: Tx, id: string): Promise<LeaveRequestRow | undefined> {
  const [r] = await tx.select().from(leaveRequests).where(eq(leaveRequests.id, id)).for("update");
  return r && toRow(r);
}

export async function findRequestView(tx: Tx, id: string): Promise<LeaveRequestView | undefined> {
  const [r] = await tx
    .select(viewSelection)
    .from(leaveRequests)
    .innerJoin(employees, eq(employees.id, leaveRequests.employeeId))
    .innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.leaveTypeId))
    .where(eq(leaveRequests.id, id));
  return r && toView(r);
}

/**
 * Locks the employee row `FOR SHARE` (a concurrent exit's status update waits, or we see it) and returns
 * the fields leave needs. Callers hold `leave:<employeeId>` first.
 */
export async function lockEmployeeForLeave(
  tx: Tx,
  employeeId: string,
): Promise<{ id: string; status: string; employmentType: string; joinedOn: string } | undefined> {
  const [r] = await tx
    .select({ id: employees.id, status: employees.status, employmentType: employees.employmentType, joinedOn: employees.joinedOn })
    .from(employees)
    .where(eq(employees.id, employeeId))
    .for("share");
  return r;
}

/**
 * True when the employee has a pending/approved request intersecting `from..to`. A `first` half and a
 * `second` half on the same single day do not overlap each other.
 */
export async function hasOverlap(
  tx: Tx,
  employeeId: string,
  from: string,
  to: string,
  half: HalfDayPart | null,
): Promise<boolean> {
  const differentHalves = half
    ? sql`(${leaveRequests.halfDayPart} is not null and ${leaveRequests.halfDayPart} <> ${half})`
    : sql`false`;
  const [r] = await tx
    .select({ id: leaveRequests.id })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.employeeId, employeeId),
        inArray(leaveRequests.status, ["pending", "approved"]),
        lte(leaveRequests.fromDate, to),
        gte(leaveRequests.toDate, from),
        sql`not ${differentHalves}`,
      ),
    )
    .limit(1);
  return !!r;
}

/** Sum of `days` of the employee's pending requests of a type whose start falls in `year`, in half-days. */
export async function pendingHalfDays(
  tx: Tx,
  employeeId: string,
  leaveTypeId: string,
  year: number,
  exceptRequestId?: string,
): Promise<number> {
  const [r] = await tx
    .select({ s: sql<string>`coalesce(sum(${leaveRequests.days}), 0)` })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.employeeId, employeeId),
        eq(leaveRequests.leaveTypeId, leaveTypeId),
        eq(leaveRequests.status, "pending"),
        gte(leaveRequests.fromDate, `${year}-01-01`),
        lte(leaveRequests.fromDate, `${year}-12-31`),
        exceptRequestId ? ne(leaveRequests.id, exceptRequestId) : undefined,
      ),
    );
  return Math.round(Number(r?.s ?? 0) * 2);
}

/** Pending half-days per leave type for one employee and year. */
export async function pendingHalfDaysByType(tx: Tx, employeeId: string, year: number): Promise<Map<string, number>> {
  const rows = await tx
    .select({ t: leaveRequests.leaveTypeId, s: sql<string>`sum(${leaveRequests.days})` })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.employeeId, employeeId),
        eq(leaveRequests.status, "pending"),
        gte(leaveRequests.fromDate, `${year}-01-01`),
        lte(leaveRequests.fromDate, `${year}-12-31`),
      ),
    )
    .groupBy(leaveRequests.leaveTypeId);
  return new Map(rows.map((r) => [r.t, Math.round(Number(r.s) * 2)]));
}

export async function insertRequestRow(
  tx: Tx,
  v: {
    tenantId: string;
    employeeId: string;
    leaveTypeId: string;
    fromDate: string;
    toDate: string;
    halfDayPart: HalfDayPart | null;
    days: number;
    reason: string | null;
  },
): Promise<LeaveRequestRow> {
  const [r] = await tx
    .insert(leaveRequests)
    .values({ ...v, days: String(v.days), status: "pending" })
    .returning();
  return toRow(r!);
}

/** Moves a request out of `from` status; returns undefined if it was no longer in `from` (defensive). */
export async function updateRequestStatus(
  tx: Tx,
  id: string,
  from: LeaveStatus,
  patch: { status: LeaveStatus; decidedBy?: string; decidedAt?: Date; decisionNote?: string | null; cancelledBy?: string },
): Promise<LeaveRequestRow | undefined> {
  const [r] = await tx
    .update(leaveRequests)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(leaveRequests.id, id), eq(leaveRequests.status, from)))
    .returning();
  return r && toRow(r);
}

export type RequestListFilter = {
  status?: LeaveStatus;
  employeeId?: string;
  departmentId?: string;
  from?: string;
  to?: string;
  excludeEmployeeId?: string;
};

/** `scope` is a predicate on the applicant (from `employeeScopeWhere`, or an own-record equality). */
export async function listRequestRows(
  tx: Tx,
  scope: SQL | undefined,
  f: RequestListFilter,
  page: { limit: number; offset: number },
  order: "newest" | "oldest" = "newest",
): Promise<{ rows: LeaveRequestView[]; total: number }> {
  const where = and(
    scope,
    f.status ? eq(leaveRequests.status, f.status) : undefined,
    f.employeeId ? eq(leaveRequests.employeeId, f.employeeId) : undefined,
    f.departmentId ? eq(employees.departmentId, f.departmentId) : undefined,
    f.from ? gte(leaveRequests.toDate, f.from) : undefined,
    f.to ? lte(leaveRequests.fromDate, f.to) : undefined,
    f.excludeEmployeeId ? ne(leaveRequests.employeeId, f.excludeEmployeeId) : undefined,
  );
  const [c] = await tx
    .select({ n: count() })
    .from(leaveRequests)
    .innerJoin(employees, eq(employees.id, leaveRequests.employeeId))
    .where(where);
  const rows = await tx
    .select(viewSelection)
    .from(leaveRequests)
    .innerJoin(employees, eq(employees.id, leaveRequests.employeeId))
    .innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.leaveTypeId))
    .where(where)
    .orderBy(
      order === "newest" ? desc(leaveRequests.fromDate) : asc(leaveRequests.fromDate),
      order === "newest" ? desc(leaveRequests.id) : asc(leaveRequests.id),
    )
    .limit(page.limit)
    .offset(page.offset);
  return { rows: rows.map(toView), total: c?.n ?? 0 };
}

/** True when the employee exists in the tenant and falls inside `scope` (undefined = all). */
export async function employeeInScope(tx: Tx, employeeId: string, scope: SQL | undefined): Promise<boolean> {
  const [r] = await tx.select({ id: employees.id }).from(employees).where(and(eq(employees.id, employeeId), scope)).limit(1);
  return !!r;
}

/**
 * Requests an exit cancels: every pending one, and approved ones starting after `leftOn`, locked
 * `FOR UPDATE` in id order. Callers hold `leave:<employeeId>` first. Approved leave on or before the
 * last day is left alone.
 */
export async function lockRequestsCancelledByExit(tx: Tx, employeeId: string, leftOn: string): Promise<LeaveRequestRow[]> {
  const rows = await tx
    .select()
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.employeeId, employeeId),
        sql`(${leaveRequests.status} = 'pending' or (${leaveRequests.status} = 'approved' and ${leaveRequests.fromDate} > ${leftOn}))`,
      ),
    )
    .orderBy(asc(leaveRequests.id))
    .for("update");
  return rows.map(toRow);
}

/** Active and on-notice employees (the ones leave years are opened for), in id order. */
export async function listLeaveEmployees(tx: Tx): Promise<{ id: string; employmentType: string; joinedOn: string }[]> {
  return tx
    .select({ id: employees.id, employmentType: employees.employmentType, joinedOn: employees.joinedOn })
    .from(employees)
    .where(inArray(employees.status, [...ACTIVE_STATUSES]))
    .orderBy(asc(employees.id));
}
