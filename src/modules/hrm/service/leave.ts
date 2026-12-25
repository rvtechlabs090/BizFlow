import { z } from "zod";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import {
  assertModule,
  assertPermission,
  getAppDb,
  publishEvent,
  recordAudit,
  withTenant,
  type AuditContext,
  type Db,
  type RequestContext,
  type Tx,
} from "@/modules/core";
import { appendLeaveStep, listLeaveSteps, type ApprovalDecision, type ApprovalStepRow } from "../repo/approvalRepo";
import { setBalanceTaken } from "../repo/balanceRepo";
import { ACTIVE_STATUSES, tenantTimezone } from "../repo/employeeRepo";
import {
  employeeInScope,
  employeeScopeWhere,
  findRequestForUpdate,
  findRequestRow,
  findRequestView,
  hasOverlap,
  insertRequestRow,
  listRequestRows,
  lockEmployeeForLeave,
  ownEmployeeWhere,
  updateRequestStatus,
  type LeaveRequestRow,
  type LeaveRequestView,
  type LeaveStatus,
} from "../repo/leaveRepo";
import { findLeaveTypeRow } from "../repo/leaveTypeRepo";
import { lockTenantScope } from "../repo/lock";
import { todayIn } from "./dates";
import {
  availableHalfFor,
  balanceUnlimited,
  type BalanceEmployee,
  ensureBalance,
  ensureBalanceForUpdate,
  fromHalf,
  leaveLockKey,
  toHalf,
} from "./leaveBalances";
import { parseIsoDate, workingDaysFor } from "./workingDays";
import { leaveApplySchema, leaveCancelSchema, leaveDecisionSchema, leaveListSchema, parseOrThrow } from "../validation/leaveSchemas";

const APPLY = "hrm.leave.apply";
const READ = "hrm.leave.read";
const APPROVE = "hrm.leave.approve";
const MANAGE = "hrm.leave.manage";
/** Furthest a request may end, in days after today (tenant timezone). */
export const LEAVE_HORIZON_DAYS = 366;
const DEFAULT_PAGE_SIZE = 25;
/** Maximum rows `listPendingApprovals` returns. */
export const PENDING_APPROVALS_CAP = 500;
const DAY_MS = 86_400_000;

export type LeaveRequest = LeaveRequestView;
export type LeaveRequestDetail = LeaveRequestView & { history: ApprovalStepRow[] };

const notFound = () => new NotFoundError("Leave request not found");
const employeeNotFound = () => new NotFoundError("Employee not found");
const typeNotFound = () => new NotFoundError("Leave type not found");
const notPending = () => new ConflictError("LEAVE_NOT_PENDING", "This request has already been decided or cancelled");
/** Resigned, terminated or retired (anything but active / on notice). */
const hasExited = (status: string) => !(ACTIVE_STATUSES as readonly string[]).includes(status);
const exited = () => new ConflictError("EMPLOYEE_EXITED", "This employee has left");
const isUuid = (id: unknown): id is string => typeof id === "string" && z.uuid().safeParse(id).success;
const asRequestId = (id: string) => {
  if (!isUuid(id)) throw notFound();
};

const addDays = (iso: string, days: number) => new Date(parseIsoDate(iso) + days * DAY_MS).toISOString().slice(0, 10);

/** Audit payload: no reason and no notes (they stay on the request and its approval history). */
const audited = (r: LeaveRequestRow) => ({
  employeeId: r.employeeId,
  leaveTypeId: r.leaveTypeId,
  fromDate: r.fromDate,
  toDate: r.toDate,
  halfDayPart: r.halfDayPart,
  days: r.days,
  status: r.status,
});

/** Who performed a step: a logged-in user, or the system (event handlers: null user and employee). */
export type LeaveActor = { audit: AuditContext; userId: string | null; employeeId: string | null };

const actorOf = (ctx: RequestContext): LeaveActor => ({ audit: ctx, userId: ctx.userId, employeeId: ctx.employeeId ?? null });

async function step(tx: Tx, ctx: RequestContext, requestId: string, decision: ApprovalDecision, note: string | null): Promise<void> {
  await appendLeaveStep(tx, {
    tenantId: ctx.tenantId,
    requestId,
    actorUserId: ctx.userId,
    actorEmployeeId: ctx.employeeId ?? null,
    decision,
    note,
  });
}

async function viewOf(tx: Tx, id: string): Promise<LeaveRequestView> {
  return (await findRequestView(tx, id))!;
}

/** True when the caller holds `code` with a scope covering the employee. */
async function covers(tx: Tx, ctx: RequestContext, code: string, employeeId: string): Promise<boolean> {
  if (!ctx.permissions.has(code)) return false;
  return employeeInScope(tx, employeeId, employeeScopeWhere(ctx, code));
}

/**
 * Applies for leave. Omitted `employeeId` (or the caller's own) = own record, needs `hrm.leave.apply`
 * (or `hrm.leave.manage` covering themself). Another employee needs `hrm.leave.manage` covering them
 * (`NotFoundError` when out of scope). Only `hrm.leave.manage` holders may backdate.
 */
export async function applyLeave(ctx: RequestContext, input: unknown, db: Db = getAppDb()): Promise<LeaveRequest> {
  assertModule(ctx, "hrm");
  const raw = (input ?? {}) as Record<string, unknown>;
  if (raw.employeeId !== undefined && !isUuid(raw.employeeId)) throw employeeNotFound();
  if (raw.leaveTypeId !== undefined && typeof raw.leaveTypeId === "string" && !isUuid(raw.leaveTypeId)) throw typeNotFound();
  const data = parseOrThrow(leaveApplySchema, input);
  parseIsoDate(data.fromDate, "fromDate");
  parseIsoDate(data.toDate, "toDate");
  if (data.fromDate.slice(0, 4) !== data.toDate.slice(0, 4)) {
    throw new ConflictError("LEAVE_SPANS_YEARS", "A request cannot span two calendar years; split it at 31 December");
  }
  const own = !data.employeeId || data.employeeId === ctx.employeeId;
  if (own && !ctx.employeeId) throw new ForbiddenError("NO_EMPLOYEE_RECORD", "Your login is not linked to an employee record");
  if (!own) assertPermission(ctx, MANAGE);
  else if (!ctx.permissions.has(APPLY) && !ctx.permissions.has(MANAGE)) throw new ForbiddenError("PERMISSION_DENIED", "Permission denied");
  const employeeId = own ? ctx.employeeId! : data.employeeId!;
  const half = data.halfDayPart ?? null;

  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const canManage = await covers(tx, ctx, MANAGE, employeeId);
      if (!own && !canManage) throw employeeNotFound();
      if (own && !canManage && !ctx.permissions.has(APPLY)) throw new ForbiddenError("PERMISSION_DENIED", "Permission denied");

      const today = todayIn(await tenantTimezone(tx, ctx.tenantId));
      if (data.fromDate < today && !canManage) {
        throw new ConflictError("LEAVE_DATE_RANGE", "Leave cannot start in the past");
      }
      if (data.toDate > addDays(today, LEAVE_HORIZON_DAYS)) {
        throw new ConflictError("LEAVE_DATE_RANGE", `Leave cannot end more than ${LEAVE_HORIZON_DAYS} days ahead`);
      }

      // Serialise every leave write of this employee: overlap and balance are read under this lock.
      await lockTenantScope(tx, ctx.tenantId, leaveLockKey(employeeId));
      const emp = await lockEmployeeForLeave(tx, employeeId);
      if (!emp) throw employeeNotFound();
      if (hasExited(emp.status)) throw exited();

      const type = await findLeaveTypeRow(tx, data.leaveTypeId);
      if (!type) throw typeNotFound();
      if (!type.active) throw new ConflictError("LEAVE_TYPE_INACTIVE", "This leave type is no longer available");
      if (half && !type.halfDayAllowed) {
        throw new ConflictError("LEAVE_HALF_DAY_NOT_ALLOWED", "This leave type cannot be taken as a half day");
      }

      const days = await workingDaysFor(tx, ctx.tenantId, data.fromDate, data.toDate, !!half);
      if (toHalf(days) <= 0) throw new ConflictError("LEAVE_NO_WORKING_DAYS", "The selected dates contain no working days");

      if (await hasOverlap(tx, employeeId, data.fromDate, data.toDate, half)) {
        throw new ConflictError("LEAVE_OVERLAP", "This overlaps another pending or approved request");
      }

      const year = Number(data.fromDate.slice(0, 4));
      const balance = await ensureBalance(tx, ctx.tenantId, emp, type, year);
      if (!balanceUnlimited(type) && toHalf(days) > (await availableHalfFor(tx, balance))) {
        throw new ConflictError("LEAVE_INSUFFICIENT_BALANCE", "There is not enough leave balance for this request");
      }

      const row = await insertRequestRow(tx, {
        tenantId: ctx.tenantId,
        employeeId,
        leaveTypeId: type.id,
        fromDate: data.fromDate,
        toDate: data.toDate,
        halfDayPart: half,
        days,
        reason: data.reason ?? null,
      });
      await step(tx, ctx, row.id, "submitted", null);
      await recordAudit(tx, ctx, { action: "leave.requested", entityType: "leave_request", entityId: row.id, after: audited(row) });
      return viewOf(tx, row.id);
    },
    db,
  );
}

/**
 * Approves or rejects a pending request. Needs `hrm.leave.approve` with scope over the applicant
 * (`NotFoundError` otherwise). Nobody decides their own request (`SELF_APPROVAL`), whatever their scope.
 */
export async function decideLeave(ctx: RequestContext, id: string, input: unknown, db: Db = getAppDb()): Promise<LeaveRequest> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, APPROVE);
  asRequestId(id);
  const data = parseOrThrow(leaveDecisionSchema, input);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const found = await findRequestRow(tx, id);
      if (!found) throw notFound();
      // The applicant already knows their own request exists, so this reveals nothing.
      if (ctx.employeeId && found.employeeId === ctx.employeeId) {
        throw new ForbiddenError("SELF_APPROVAL", "You cannot approve or reject your own leave request");
      }
      if (!(await covers(tx, ctx, APPROVE, found.employeeId))) throw notFound();

      // Lock order (all leave writers): leave:<employeeId> -> employee row (share) -> request row -> balance row.
      await lockTenantScope(tx, ctx.tenantId, leaveLockKey(found.employeeId));
      const emp = (await lockEmployeeForLeave(tx, found.employeeId))!;
      const req = (await findRequestForUpdate(tx, id))!;
      if (req.status !== "pending") throw notPending();

      const now = new Date();
      if (data.decision === "approve") {
        // An exited employee's pending request can still be rejected (releasing the days), never approved.
        if (hasExited(emp.status)) throw exited();
        const type = (await findLeaveTypeRow(tx, req.leaveTypeId))!;
        const year = Number(req.fromDate.slice(0, 4));
        const balance = await ensureBalanceForUpdate(tx, ctx.tenantId, emp, type, year);
        if (!balanceUnlimited(type) && toHalf(req.days) > (await availableHalfFor(tx, balance, req.id))) {
          throw new ConflictError("LEAVE_INSUFFICIENT_BALANCE", "There is not enough leave balance to approve this request");
        }
        await setBalanceTaken(tx, balance.id, fromHalf(toHalf(balance.taken) + toHalf(req.days)));
        const updated = await updateRequestStatus(tx, id, "pending", {
          status: "approved",
          decidedBy: ctx.userId,
          decidedAt: now,
          decisionNote: data.note ?? null,
        });
        if (!updated) throw notPending();
        await step(tx, ctx, id, "approved", data.note ?? null);
        await recordAudit(tx, ctx, {
          action: "leave.approved",
          entityType: "leave_request",
          entityId: id,
          before: { status: "pending" },
          after: audited(updated),
        });
        await publishEvent(tx, ctx.tenantId, "LeaveApproved", {
          requestId: id,
          employeeId: req.employeeId,
          leaveTypeCode: type.code,
          fromDate: req.fromDate,
          toDate: req.toDate,
          days: req.days,
          halfDayPart: req.halfDayPart ?? null,
        });
      } else {
        const updated = await updateRequestStatus(tx, id, "pending", {
          status: "rejected",
          decidedBy: ctx.userId,
          decidedAt: now,
          decisionNote: data.note ?? null,
        });
        if (!updated) throw notPending();
        await step(tx, ctx, id, "rejected", data.note ?? null);
        await recordAudit(tx, ctx, {
          action: "leave.rejected",
          entityType: "leave_request",
          entityId: id,
          before: { status: "pending" },
          after: audited(updated),
        });
      }
      return viewOf(tx, id);
    },
    db,
  );
}

/**
 * The one cancel transition (pending or approved -> cancelled), shared by `cancelLeave` and the
 * `EmployeeExited` handler. The caller holds `leave:<employeeId>`, has locked the employee row and
 * re-read `req` under `FOR UPDATE`. An approved request returns its taken days (never clamped: drift
 * throws) and publishes `LeaveCancelled`; a pending one needs no balance write (pending is derived).
 * Writes the `cancelled` approval step and the audit row; `decisionNote` is stored when given.
 */
export async function cancelLockedRequest(
  tx: Tx,
  actor: LeaveActor,
  emp: BalanceEmployee,
  req: LeaveRequestRow,
  opts: { note: string | null; decisionNote?: string },
): Promise<void> {
  const tenantId = actor.audit.tenantId;
  const wasApproved = req.status === "approved";
  if (wasApproved) {
    const type = (await findLeaveTypeRow(tx, req.leaveTypeId))!;
    const balance = await ensureBalanceForUpdate(tx, tenantId, emp, type, Number(req.fromDate.slice(0, 4)));
    const taken = toHalf(balance.taken) - toHalf(req.days);
    // Never clamp: drift between requests and the balance must surface, and the transaction rolls back.
    if (taken < 0) throw new ConflictError("LEAVE_BALANCE_INCONSISTENT", "The leave balance does not match this request; ask HR to review it");
    await setBalanceTaken(tx, balance.id, fromHalf(taken));
  }
  const updated = await updateRequestStatus(tx, req.id, req.status as LeaveStatus, {
    status: "cancelled",
    ...(actor.userId ? { cancelledBy: actor.userId } : {}),
    ...(opts.decisionNote !== undefined ? { decisionNote: opts.decisionNote } : {}),
  });
  if (!updated) throw notPending();
  await appendLeaveStep(tx, {
    tenantId,
    requestId: req.id,
    actorUserId: actor.userId,
    actorEmployeeId: actor.employeeId,
    decision: "cancelled",
    note: opts.note,
  });
  await recordAudit(tx, actor.audit, {
    action: "leave.cancelled",
    entityType: "leave_request",
    entityId: req.id,
    before: { status: req.status },
    after: audited(updated),
  });
  if (wasApproved) {
    await publishEvent(tx, tenantId, "LeaveCancelled", {
      requestId: req.id,
      employeeId: req.employeeId,
      fromDate: req.fromDate,
      toDate: req.toDate,
    });
  }
}

/**
 * Cancels a request. Pending: the applicant or a `hrm.leave.manage` holder covering them. Approved: the
 * applicant only while `fromDate >= today` (tenant timezone), a manage holder at any time; the taken days
 * are returned and `LeaveCancelled` is published.
 */
export async function cancelLeave(ctx: RequestContext, id: string, input: unknown = {}, db: Db = getAppDb()): Promise<LeaveRequest> {
  assertModule(ctx, "hrm");
  asRequestId(id);
  const data = parseOrThrow(leaveCancelSchema, input ?? {});
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const found = await findRequestRow(tx, id);
      if (!found) throw notFound();
      const applicant = !!ctx.employeeId && found.employeeId === ctx.employeeId && ctx.permissions.has(APPLY);
      const canManage = await covers(tx, ctx, MANAGE, found.employeeId);
      if (!applicant && !canManage) {
        const visible =
          (!!ctx.employeeId && found.employeeId === ctx.employeeId) ||
          (await covers(tx, ctx, READ, found.employeeId)) ||
          (await covers(tx, ctx, APPROVE, found.employeeId));
        if (visible) throw new ForbiddenError("PERMISSION_DENIED", "Permission denied");
        throw notFound();
      }

      await lockTenantScope(tx, ctx.tenantId, leaveLockKey(found.employeeId));
      const emp = (await lockEmployeeForLeave(tx, found.employeeId))!;
      const req = (await findRequestForUpdate(tx, id))!;
      if (req.status !== "pending" && req.status !== "approved") throw notPending();
      const wasApproved = req.status === "approved";
      if (wasApproved && !canManage) {
        const today = todayIn(await tenantTimezone(tx, ctx.tenantId));
        if (req.fromDate < today) {
          throw new ConflictError("LEAVE_ALREADY_STARTED", "Approved leave that has already started can only be cancelled by HR");
        }
      }

      await cancelLockedRequest(tx, actorOf(ctx), emp, req, { note: data.note ?? null });
      return viewOf(tx, id);
    },
    db,
  );
}

/**
 * Lists requests. `mine: true` = the caller's own record (needs `hrm.leave.apply` or `hrm.leave.read`);
 * otherwise needs `hrm.leave.read` and only rows inside its scope appear.
 */
export async function listLeaveRequests(
  ctx: RequestContext,
  filter: unknown = {},
  db: Db = getAppDb(),
): Promise<{ rows: LeaveRequest[]; total: number }> {
  assertModule(ctx, "hrm");
  const f = parseOrThrow(leaveListSchema, filter ?? {});
  if (f.from) parseIsoDate(f.from, "from");
  if (f.to) parseIsoDate(f.to, "to");
  if (f.from && f.to && f.to < f.from) throw new ValidationError({ to: ["The end date cannot be before the start date"] });
  let scope;
  if (f.mine) {
    if (!ctx.permissions.has(APPLY) && !ctx.permissions.has(READ)) throw new ForbiddenError("PERMISSION_DENIED", "Permission denied");
    if (!ctx.employeeId) return { rows: [], total: 0 };
    scope = ownEmployeeWhere(ctx.employeeId);
  } else {
    assertPermission(ctx, READ);
    scope = employeeScopeWhere(ctx, READ);
  }
  const pageSize = f.pageSize ?? DEFAULT_PAGE_SIZE;
  const page = f.page ?? 1;
  return withTenant(
    ctx.tenantId,
    (tx) =>
      listRequestRows(
        tx,
        scope,
        { status: f.status, employeeId: f.employeeId, departmentId: f.departmentId, from: f.from, to: f.to },
        { limit: pageSize, offset: (page - 1) * pageSize },
      ),
    db,
  );
}

/**
 * Pending requests the caller may decide: inside the `hrm.leave.approve` scope, never their own. Oldest first.
 * Capped at `PENDING_APPROVALS_CAP` (500) rows; UI callers must not assume the list is complete beyond that
 * (paging arrives with the approvals page, Task 7).
 */
export async function listPendingApprovals(ctx: RequestContext, db: Db = getAppDb()): Promise<LeaveRequest[]> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, APPROVE);
  return withTenant(
    ctx.tenantId,
    async (tx) =>
      (
        await listRequestRows(
          tx,
          employeeScopeWhere(ctx, APPROVE),
          { status: "pending", excludeEmployeeId: ctx.employeeId },
          { limit: PENDING_APPROVALS_CAP, offset: 0 },
          "oldest",
        )
      ).rows,
    db,
  );
}

/**
 * One request with its approval history. Visible to the applicant, and to holders of `hrm.leave.read`,
 * `hrm.leave.approve` or `hrm.leave.manage` whose scope covers the applicant; otherwise `NotFoundError`.
 */
export async function getLeaveRequest(ctx: RequestContext, id: string, db: Db = getAppDb()): Promise<LeaveRequestDetail> {
  assertModule(ctx, "hrm");
  if (![APPLY, READ, APPROVE, MANAGE].some((c) => ctx.permissions.has(c))) throw new ForbiddenError("PERMISSION_DENIED", "Permission denied");
  asRequestId(id);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const r = await findRequestView(tx, id);
      if (!r) throw notFound();
      const own = !!ctx.employeeId && r.employeeId === ctx.employeeId;
      let visible = own;
      for (const code of [READ, APPROVE, MANAGE]) {
        if (visible) break;
        visible = await covers(tx, ctx, code, r.employeeId);
      }
      if (!visible) throw notFound();
      return { ...r, history: await listLeaveSteps(tx, id) };
    },
    db,
  );
}

