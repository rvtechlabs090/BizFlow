import { z } from "zod";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import {
  assertModule,
  assertPermission,
  getAppDb,
  invalidateTenantCache,
  publishEvent,
  recordAudit,
  withTenant,
  type Db,
  type RequestContext,
  type Tx,
} from "@/modules/core";
import {
  findEmployeeInScope,
  detachPendingInvitations,
  linkedMembershipId,
  tenantTimezone,
  updateEmployeeRow,
  type EmployeeRow,
} from "../repo/employeeRepo";
import { insertHistory } from "../repo/historyRepo";
import { lockTenantScope } from "../repo/lock";
import {
  clearDepartmentHeads,
  findCase,
  findOpenCase,
  insertCase,
  listCaseRows,
  listOpenCases,
  listOpenExitCases,
  updateOpenCase,
  type CaseRow,
} from "../repo/lifecycleRepo";
import {
  checklistKeySchema,
  completeCaseSchema,
  confirmProbationSchema,
  newChecklist,
  parseOrThrow,
  startCaseSchema,
  type ChecklistItem,
} from "../validation/lifecycleSchemas";

const READ = "hrm.lifecycle.read";
const MANAGE = "hrm.lifecycle.manage";
const EXITED = ["resigned", "terminated", "retired"];

export type LifecycleCase = {
  id: string;
  employeeId: string;
  type: CaseRow["type"];
  status: CaseRow["status"];
  noticeDate: string | null;
  lastWorkingDay: string | null;
  reason: string | null;
  checklist: ChecklistItem[];
  completedAt: Date | null;
  exitStatus: string | null;
  createdAt: Date;
};

const toCase = (r: CaseRow): LifecycleCase => ({
  id: r.id,
  employeeId: r.employeeId,
  type: r.type,
  status: r.status,
  noticeDate: r.noticeDate,
  lastWorkingDay: r.lastWorkingDay,
  reason: r.reason,
  checklist: r.checklist as ChecklistItem[],
  completedAt: r.completedAt,
  exitStatus: r.exitStatus,
  createdAt: r.createdAt,
});

const notFound = () => new NotFoundError("Employee not found");
const caseNotFound = () => new NotFoundError("Case not found");
const asId = (id: string, err: () => Error = notFound): string => {
  if (!z.uuid().safeParse(id).success) throw err();
  return id;
};
const fieldError = (field: string, message: string) => new ValidationError({ [field]: [message] });

const MAX_FUTURE_DAYS = 366;

/** Closes an open case; a concurrent close makes this a conflict instead of a silent overwrite. */
async function closeOrUpdate(tx: Tx, id: string, patch: Parameters<typeof updateOpenCase>[2]): Promise<CaseRow> {
  const r = await updateOpenCase(tx, id, patch);
  if (!r) throw new ConflictError("CASE_CLOSED", "This case is already closed");
  return r;
}

function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function todayIn(timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

async function manageableEmployee(tx: Tx, ctx: RequestContext, id: string): Promise<EmployeeRow> {
  const row = await findEmployeeInScope(tx, ctx, MANAGE, id);
  if (!row) throw notFound();
  if (EXITED.includes(row.status)) throw new ConflictError("EMPLOYEE_EXITED", "This employee has left");
  return row;
}

/** The case plus its employee, both inside the caller's `hrm.lifecycle.manage` scope. */
async function openCaseFor(tx: Tx, ctx: RequestContext, caseId: string): Promise<{ c: CaseRow; emp: EmployeeRow }> {
  const c = await findCase(tx, caseId);
  if (!c) throw caseNotFound();
  const emp = await findEmployeeInScope(tx, ctx, MANAGE, c.employeeId);
  if (!emp) throw caseNotFound();
  if (EXITED.includes(emp.status)) throw new ConflictError("EMPLOYEE_EXITED", "This employee has left");
  if (c.status !== "open") throw new ConflictError("CASE_CLOSED", "This case is already closed");
  return { c, emp };
}

/** Needs `hrm.lifecycle.manage` on the employee's scope. Exit cases move the employee to `on_notice`. */
export async function startLifecycleCase(
  ctx: RequestContext,
  employeeId: string,
  input: unknown,
  db: Db = getAppDb(),
): Promise<LifecycleCase> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, MANAGE);
  asId(employeeId);
  const data = parseOrThrow(startCaseSchema, input);
  const isExit = data.type !== "onboarding";
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "employees");
      const emp = await manageableEmployee(tx, ctx, employeeId);
      if (await findOpenCase(tx, employeeId, data.type)) {
        throw new ConflictError("CASE_ALREADY_OPEN", "An open case of this type already exists");
      }
      if (isExit) {
        const limit = addDays(todayIn(await tenantTimezone(tx, ctx.tenantId)), MAX_FUTURE_DAYS);
        if (data.lastWorkingDay! < emp.joinedOn) {
          throw fieldError("lastWorkingDay", "Last working day cannot be before the joining date");
        }
        if (data.lastWorkingDay! > limit) throw fieldError("lastWorkingDay", "Last working day is too far in the future");
        if (data.noticeDate && data.noticeDate < emp.joinedOn) {
          throw fieldError("noticeDate", "Notice date cannot be before the joining date");
        }
        if (data.noticeDate && data.noticeDate > limit) throw fieldError("noticeDate", "Notice date is too far in the future");
      }
      const row = await insertCase(tx, {
        tenantId: ctx.tenantId,
        employeeId,
        type: data.type,
        noticeDate: isExit ? (data.noticeDate ?? null) : null,
        lastWorkingDay: isExit ? data.lastWorkingDay! : null,
        reason: data.reason ?? null,
        checklist: newChecklist(data.type),
      });
      if (isExit && emp.status !== "on_notice") await updateEmployeeRow(tx, employeeId, { status: "on_notice" });
      await recordAudit(tx, ctx, {
        action: "lifecycle.started",
        entityType: "lifecycle_case",
        entityId: row.id,
        after: {
          employeeId,
          type: row.type,
          noticeDate: row.noticeDate,
          lastWorkingDay: row.lastWorkingDay,
          employeeStatus: isExit ? "on_notice" : emp.status,
        },
      });
      return toCase(row);
    },
    db,
  );
}

/** Needs `hrm.lifecycle.manage`; audited. */
export async function toggleChecklistItem(
  ctx: RequestContext,
  caseId: string,
  itemKey: string,
  done: boolean,
  db: Db = getAppDb(),
): Promise<LifecycleCase> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, MANAGE);
  asId(caseId, caseNotFound);
  const key = parseOrThrow(checklistKeySchema, itemKey);
  const flag = done === true;
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "employees");
      const { c } = await openCaseFor(tx, ctx, caseId);
      const list = c.checklist as ChecklistItem[];
      if (!list.some((i) => i.key === key)) throw fieldError("itemKey", "Unknown checklist item");
      const next = list.map((i) =>
        i.key !== key
          ? i
          : { ...i, done: flag, doneAt: flag ? new Date().toISOString() : null, doneBy: flag ? ctx.userId : null },
      );
      const row = await closeOrUpdate(tx, caseId, { checklist: next });
      await recordAudit(tx, ctx, {
        action: "lifecycle.checklist_toggled",
        entityType: "lifecycle_case",
        entityId: caseId,
        before: { itemKey: key, done: !flag },
        after: { itemKey: key, done: flag },
      });
      return toCase(row);
    },
    db,
  );
}

/**
 * Needs `hrm.lifecycle.manage`. Onboarding needs every item done. Resignation/termination exit the
 * employee: status, `left_on`, `exit` history, `EmployeeExited`, `employee.exited` audit; departments
 * the employee headed lose their head (audited). Direct reports keep `manager_employee_id`: HR must
 * reassign them. The login is not disabled (P4).
 */
export async function completeLifecycleCase(
  ctx: RequestContext,
  caseId: string,
  input: unknown,
  db: Db = getAppDb(),
): Promise<void> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, MANAGE);
  asId(caseId, caseNotFound);
  const data = parseOrThrow(completeCaseSchema, input ?? {});
  let exited = false;
  await withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "employees");
      const { c, emp } = await openCaseFor(tx, ctx, caseId);
      if (c.type !== "resignation" && data.exitStatus !== undefined) {
        throw fieldError("exitStatus", "Only a resignation can be completed as resigned or retired");
      }
      if (c.type === "onboarding") {
        const open = (c.checklist as ChecklistItem[]).filter((i) => !i.done);
        if (open.length) throw new ConflictError("CHECKLIST_INCOMPLETE", "Every checklist item must be done first");
        await closeOrUpdate(tx, caseId, { status: "completed", completedAt: new Date() });
        await recordAudit(tx, ctx, {
          action: "lifecycle.completed",
          entityType: "lifecycle_case",
          entityId: caseId,
          after: { employeeId: c.employeeId, type: c.type },
        });
        return;
      }

      // Exits only (not onboarding): same order as the CSV import (employees, then departments), so
      // no deadlock, and a department cannot be handed to an employee who is exiting in parallel.
      await lockTenantScope(tx, ctx.tenantId, "departments");
      if (EXITED.includes(emp.status)) throw new ConflictError("EMPLOYEE_EXITED", "This employee has left");
      const today = todayIn(await tenantTimezone(tx, ctx.tenantId));
      if (c.lastWorkingDay! > today) {
        throw new ConflictError("LAST_DAY_IN_FUTURE", "The last working day has not been reached yet");
      }
      const status = c.type === "termination" ? "terminated" : (data.exitStatus ?? "resigned");
      const leftOn = c.lastWorkingDay!;
      await updateEmployeeRow(tx, emp.id, { status, leftOn });
      await closeOrUpdate(tx, caseId, { status: "completed", completedAt: new Date(), exitStatus: status });
      // The record is read-only from now on: every other open case of the person is cancelled.
      for (const other of await listOpenCases(tx, emp.id)) {
        await closeOrUpdate(tx, other.id, { status: "cancelled" });
        await recordAudit(tx, ctx, {
          action: "lifecycle.cancelled",
          entityType: "lifecycle_case",
          entityId: other.id,
          after: { employeeId: emp.id, type: other.type, reason: "employee_exited" },
        });
      }
      const invitationsDetached = await detachPendingInvitations(tx, ctx.tenantId, emp.id);
      await insertHistory(tx, {
        tenantId: ctx.tenantId,
        employeeId: emp.id,
        effectiveOn: leftOn,
        changeType: "exit",
        from: { status: emp.status },
        to: { status, leftOn },
        note: data.note ?? null,
        createdBy: ctx.userId,
      });
      const membershipId = await linkedMembershipId(tx, ctx.tenantId, emp.id);
      await publishEvent(tx, ctx.tenantId, "EmployeeExited", { employeeId: emp.id, leftOn, status, membershipId });
      await recordAudit(tx, ctx, {
        action: "employee.exited",
        entityType: "employee",
        entityId: emp.id,
        before: { status: emp.status, leftOn: emp.leftOn },
        after: { status, leftOn, caseId, type: c.type, invitationsDetached },
      });
      for (const d of await clearDepartmentHeads(tx, emp.id)) {
        await recordAudit(tx, ctx, {
          action: "department.updated",
          entityType: "department",
          entityId: d.id,
          before: { headEmployeeId: emp.id },
          after: { headEmployeeId: null },
        });
      }
      exited = true;
    },
    db,
  );
  // Scope (department head, own record) is derived from employees/departments and cached.
  if (exited) invalidateTenantCache(ctx.tenantId);
}

/** Needs `hrm.lifecycle.manage`. Cancelling an exit case restores `active` unless another exit case is open. */
export async function cancelLifecycleCase(ctx: RequestContext, caseId: string, db: Db = getAppDb()): Promise<void> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, MANAGE);
  asId(caseId, caseNotFound);
  await withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "employees");
      const { c, emp } = await openCaseFor(tx, ctx, caseId);
      await closeOrUpdate(tx, caseId, { status: "cancelled" });
      let restored = false;
      if (c.type !== "onboarding" && emp.status === "on_notice" && (await listOpenExitCases(tx, emp.id)).length === 0) {
        await updateEmployeeRow(tx, emp.id, { status: "active" });
        restored = true;
      }
      await recordAudit(tx, ctx, {
        action: "lifecycle.cancelled",
        entityType: "lifecycle_case",
        entityId: caseId,
        after: { employeeId: c.employeeId, type: c.type, employeeStatus: restored ? "active" : emp.status },
      });
    },
    db,
  );
}

/** Needs `hrm.lifecycle.manage`. Probation -> permanent; `confirmedOn` between joining and today. */
export async function confirmProbation(
  ctx: RequestContext,
  employeeId: string,
  input: unknown,
  db: Db = getAppDb(),
): Promise<void> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, MANAGE);
  asId(employeeId);
  const { confirmedOn } = parseOrThrow(confirmProbationSchema, input);
  await withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "employees");
      const emp = await manageableEmployee(tx, ctx, employeeId);
      if (emp.employmentType !== "probation") {
        throw new ConflictError("NOT_ON_PROBATION", "Only an employee on probation can be confirmed");
      }
      const today = todayIn(await tenantTimezone(tx, ctx.tenantId));
      if (confirmedOn < emp.joinedOn || confirmedOn > today) {
        throw fieldError("confirmedOn", "Must be between the joining date and today");
      }
      await updateEmployeeRow(tx, employeeId, { employmentType: "permanent", confirmedOn });
      await insertHistory(tx, {
        tenantId: ctx.tenantId,
        employeeId,
        effectiveOn: confirmedOn,
        changeType: "confirmation",
        from: { employmentType: "probation" },
        to: { employmentType: "permanent", confirmedOn },
        createdBy: ctx.userId,
      });
      await recordAudit(tx, ctx, {
        action: "employee.confirmed",
        entityType: "employee",
        entityId: employeeId,
        before: { employmentType: "probation", confirmedOn: emp.confirmedOn },
        after: { employmentType: "permanent", confirmedOn },
      });
    },
    db,
  );
}

/** Newest first. Needs `hrm.lifecycle.read` on the employee's scope. */
export async function listLifecycleCases(ctx: RequestContext, employeeId: string, db: Db = getAppDb()): Promise<LifecycleCase[]> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, READ);
  asId(employeeId);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      if (!(await findEmployeeInScope(tx, ctx, READ, employeeId))) throw notFound();
      return (await listCaseRows(tx, employeeId)).map(toCase);
    },
    db,
  );
}
