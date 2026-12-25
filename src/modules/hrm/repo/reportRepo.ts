import { and, asc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { scopeFilterFor, type RequestContext, type Tx } from "@/modules/core";
import { departments, employees, leaveBalances, leaveRequests, leaveTypes } from "../db/schema";


/** Row filter on `employees` for the caller's scope on `code` (undefined = all). Fails closed. */
const scopeWhere = (ctx: RequestContext, code: string): SQL | undefined =>
  scopeFilterFor(ctx, code, { employeeId: employees.id, departmentId: employees.departmentId, branchId: employees.branchId });

const deptName = sql<string>`coalesce(${departments.name}, 'Unassigned')`;
const deptJoin = and(eq(departments.tenantId, employees.tenantId), eq(departments.id, employees.departmentId));

type Base = { departmentId?: string; limit: number };
export type ReportRow = Record<string, string | number | null>;

export async function headcountRows(tx: Tx, ctx: RequestContext, code: string, f: Base & { asOf: string }): Promise<ReportRow[]> {
  const employed = or(
    sql`${employees.leftOn} > ${f.asOf}`,
    and(isNull(employees.leftOn), sql`${employees.status} not in ('resigned','terminated','retired')`),
  );
  const status = sql<string>`case when ${employees.leftOn} > ${f.asOf} and ${employees.status} in ('resigned','terminated','retired') then 'active' else ${employees.status} end`;
  const rows = await tx
    .select({ department: deptName, employmentType: employees.employmentType, status, count: sql<number>`count(*)::int` })
    .from(employees)
    .leftJoin(departments, deptJoin)
    .where(and(scopeWhere(ctx, code), f.departmentId ? eq(employees.departmentId, f.departmentId) : undefined, lte(employees.joinedOn, f.asOf), employed))
    .groupBy(sql`1, 2, 3`)
    .orderBy(sql`1, 2, 3`)
    .limit(f.limit);
  return rows;
}

export async function joinersLeaversRows(tx: Tx, ctx: RequestContext, code: string, f: Base & { from: string; to: string }): Promise<ReportRow[]> {
  const cols = { employeeNo: employees.employeeNo, employeeName: employees.fullName, department: deptName };
  const scope = and(scopeWhere(ctx, code), f.departmentId ? eq(employees.departmentId, f.departmentId) : undefined);
  const joined = await tx
    .select({ ...cols, date: employees.joinedOn })
    .from(employees)
    .leftJoin(departments, deptJoin)
    .where(and(scope, gte(employees.joinedOn, f.from), lte(employees.joinedOn, f.to)))
    .orderBy(asc(employees.joinedOn), asc(employees.employeeNo))
    .limit(f.limit);
  const left = await tx
    .select({ ...cols, date: employees.leftOn })
    .from(employees)
    .leftJoin(departments, deptJoin)
    .where(and(scope, gte(employees.leftOn, f.from), lte(employees.leftOn, f.to)))
    .orderBy(asc(employees.leftOn), asc(employees.employeeNo))
    .limit(f.limit);
  const all: ReportRow[] = [
    ...joined.map((r) => ({ type: "Joined", ...r })),
    ...left.map((r) => ({ type: "Left", ...r })),
  ];
  all.sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.employeeNo).localeCompare(String(b.employeeNo)) || String(a.type).localeCompare(String(b.type)));
  return all.slice(0, f.limit);
}

const yearRange = (year: number) => ({ start: `${year}-01-01`, end: `${year}-12-31` });

export async function leaveSummaryRows(tx: Tx, ctx: RequestContext, code: string, f: Base & { year: number }): Promise<ReportRow[]> {
  const { start, end } = yearRange(f.year);
  const rows = await tx
    .select({
      department: deptName,
      leaveType: leaveTypes.name,
      taken: sql<string>`coalesce(sum(${leaveRequests.days}) filter (where ${leaveRequests.status} = 'approved'), 0)`,
      pending: sql<string>`coalesce(sum(${leaveRequests.days}) filter (where ${leaveRequests.status} = 'pending'), 0)`,
    })
    .from(leaveRequests)
    .innerJoin(employees, and(eq(employees.tenantId, leaveRequests.tenantId), eq(employees.id, leaveRequests.employeeId)))
    .innerJoin(leaveTypes, and(eq(leaveTypes.tenantId, leaveRequests.tenantId), eq(leaveTypes.id, leaveRequests.leaveTypeId)))
    .leftJoin(departments, deptJoin)
    .where(
      and(
        scopeWhere(ctx, code),
        f.departmentId ? eq(employees.departmentId, f.departmentId) : undefined,
        inArray(leaveRequests.status, ["approved", "pending"]),
        gte(leaveRequests.fromDate, start),
        lte(leaveRequests.fromDate, end),
      ),
    )
    .groupBy(departments.id, leaveTypes.id)
    .orderBy(asc(deptName), asc(leaveTypes.name), asc(leaveTypes.id), asc(departments.id))
    .limit(f.limit);
  return rows.map((r) => ({ ...r, taken: Number(r.taken), pending: Number(r.pending) }));
}

export async function leaveBalanceRows(tx: Tx, ctx: RequestContext, code: string, f: Base & { year: number }): Promise<ReportRow[]> {
  const { start, end } = yearRange(f.year);
  const pending = sql<string>`coalesce((select sum(r.days) from leave_requests r where r.tenant_id = ${leaveBalances.tenantId}
    and r.employee_id = ${leaveBalances.employeeId} and r.leave_type_id = ${leaveBalances.leaveTypeId} and r.status = 'pending'
    and r.from_date between ${start} and ${end}), 0)`;
  const rows = await tx
    .select({
      employeeNo: employees.employeeNo,
      employeeName: employees.fullName,
      department: deptName,
      leaveType: leaveTypes.name,
      entitled: leaveBalances.entitled,
      carried: leaveBalances.carried,
      adjusted: leaveBalances.adjusted,
      taken: leaveBalances.taken,
      pending,
    })
    .from(leaveBalances)
    .innerJoin(employees, and(eq(employees.tenantId, leaveBalances.tenantId), eq(employees.id, leaveBalances.employeeId)))
    .innerJoin(leaveTypes, and(eq(leaveTypes.tenantId, leaveBalances.tenantId), eq(leaveTypes.id, leaveBalances.leaveTypeId)))
    .leftJoin(departments, deptJoin)
    .where(and(scopeWhere(ctx, code), f.departmentId ? eq(employees.departmentId, f.departmentId) : undefined, eq(leaveBalances.year, f.year)))
    .orderBy(asc(employees.employeeNo), asc(leaveTypes.sortOrder), asc(leaveTypes.name))
    .limit(f.limit);
  return rows.map((r) => {
    const [entitled, carried, adjusted, taken, pend] = [r.entitled, r.carried, r.adjusted, r.taken, r.pending].map(Number) as [number, number, number, number, number];
    return { ...r, entitled, carried, adjusted, taken, pending: pend, available: entitled + carried + adjusted - taken - pend };
  });
}

export async function probationDueRows(tx: Tx, ctx: RequestContext, code: string, f: Base & { today: string; until: string }): Promise<ReportRow[]> {
  return tx
    .select({
      employeeNo: employees.employeeNo,
      employeeName: employees.fullName,
      department: deptName,
      joinedOn: employees.joinedOn,
      probationEndsOn: employees.probationEndsOn,
      overdue: sql<string>`case when ${employees.probationEndsOn} < ${f.today} then 'Yes' else 'No' end`,
    })
    .from(employees)
    .leftJoin(departments, deptJoin)
    .where(
      and(
        scopeWhere(ctx, code),
        f.departmentId ? eq(employees.departmentId, f.departmentId) : undefined,
        isNull(employees.confirmedOn),
        sql`${employees.status} not in ('resigned','terminated','retired')`,
        lte(employees.probationEndsOn, f.until),
      ),
    )
    .orderBy(asc(employees.probationEndsOn), asc(employees.employeeNo))
    .limit(f.limit);
}

/** Day of month only: the date of birth column is read inside SQL and never leaves it. */
export async function birthdayRows(tx: Tx, ctx: RequestContext, code: string, f: Base & { month: number }): Promise<ReportRow[]> {
  const day = sql<number>`extract(day from ${employees.dob})::int`;
  return tx
    .select({ employeeNo: employees.employeeNo, employeeName: employees.fullName, department: deptName, dayOfMonth: day })
    .from(employees)
    .leftJoin(departments, deptJoin)
    .where(
      and(
        scopeWhere(ctx, code),
        f.departmentId ? eq(employees.departmentId, f.departmentId) : undefined,
        sql`${employees.status} not in ('resigned','terminated','retired')`,
        sql`extract(month from ${employees.dob}) = ${f.month}`,
      ),
    )
    .orderBy(asc(day), asc(employees.employeeNo))
    .limit(f.limit);
}
