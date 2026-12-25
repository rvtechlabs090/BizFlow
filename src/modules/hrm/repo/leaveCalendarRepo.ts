import { and, asc, eq, gte, lte, type SQL } from "drizzle-orm";
import type { Tx } from "@/modules/core";
import { employees, leaveRequests, leaveTypes } from "../db/schema";

/**
 * Approved requests overlapping `first..last`, joined to the applicant's name and the leave type.
 * Selects no reason, decision note or sensitive employee column. `scope` is the caller's predicate on `employees`.
 */
export async function listApprovedLeaveInMonth(tx: Tx, scope: SQL | undefined, first: string, last: string, limit: number) {
  return tx
    .select({
      employeeId: leaveRequests.employeeId,
      name: employees.fullName,
      from: leaveRequests.fromDate,
      to: leaveRequests.toDate,
      days: leaveRequests.days,
      halfDayPart: leaveRequests.halfDayPart,
      typeCode: leaveTypes.code,
      typeName: leaveTypes.name,
    })
    .from(leaveRequests)
    .innerJoin(employees, eq(employees.id, leaveRequests.employeeId))
    .innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.leaveTypeId))
    .where(and(scope, eq(leaveRequests.status, "approved"), lte(leaveRequests.fromDate, last), gte(leaveRequests.toDate, first)))
    .orderBy(asc(employees.fullName), asc(employees.employeeNo), asc(leaveRequests.fromDate), asc(leaveRequests.id))
    .limit(limit);
}
