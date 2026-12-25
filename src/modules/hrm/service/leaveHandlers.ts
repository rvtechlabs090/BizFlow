import { z } from "zod";
import { logger } from "@/lib/logger";
import { recordAudit, registerEventHandler, type AuditContext, type OutboxEvent, type Tx } from "@/modules/core";
import { ACTIVE_STATUSES, tenantTimezone } from "../repo/employeeRepo";
import { findBalanceRow } from "../repo/balanceRepo";
import { lockEmployeeForLeave, lockRequestsCancelledByExit } from "../repo/leaveRepo";
import { listLeaveTypeRows } from "../repo/leaveTypeRepo";
import { lockTenantScope } from "../repo/lock";
import { todayIn } from "./dates";
import { cancelLockedRequest } from "./leave";
import { ensureBalance, leaveLockKey } from "./leaveBalances";

export const JOINED_HANDLER = "hrm.leave.seed_balances";
export const EXITED_HANDLER = "hrm.leave.cleanup";
export const EXIT_NOTE = "Employee exited";

const uuid = z.uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const joinedPayload = z.object({ employeeId: uuid, joinedOn: isoDate });
const exitedPayload = z.object({ employeeId: uuid, leftOn: isoDate });

/** A payload that can never be handled is dropped, loudly: event id and handler only, never contents. */
function ignored(event: OutboxEvent, handler: string): void {
  logger.warn("outbox event ignored: malformed payload", { eventId: event.id, type: event.type, handler });
}

/** Audit identity of an event handler: no user, the event id as the request id. */
const systemAudit = (event: OutboxEvent): AuditContext => ({
  tenantId: event.tenantId,
  userId: null,
  actingAsSupport: false,
  ip: "system",
  requestId: `event:${event.id}`,
});

/**
 * `EmployeeJoined {employeeId, joinedOn}`: creates the missing balances of every active type for the
 * joining year (the year of the employee's `joined_on`, or the current tenant-timezone year if later):
 * full entitlement for `annual` types, pro-rated by remaining months for `prorated` ones. Existing
 * balances are untouched, so redelivery changes nothing. An unknown, malformed or already-exited
 * employee is a no-op (retrying could never succeed).
 */
export async function seedBalancesForJoiner(tx: Tx, event: OutboxEvent): Promise<void> {
  const p = joinedPayload.safeParse(event.payload);
  if (!p.success) return ignored(event, JOINED_HANDLER);
  const { employeeId } = p.data;
  await lockTenantScope(tx, event.tenantId, leaveLockKey(employeeId));
  const emp = await lockEmployeeForLeave(tx, employeeId);
  if (!emp || !(ACTIVE_STATUSES as readonly string[]).includes(emp.status)) return;

  const currentYear = Number(todayIn(await tenantTimezone(tx, event.tenantId)).slice(0, 4));
  const year = Math.max(Number(emp.joinedOn.slice(0, 4)), currentYear);
  const created: { code: string; entitled: number }[] = [];
  for (const type of await listLeaveTypeRows(tx, false)) {
    if (await findBalanceRow(tx, emp.id, type.id, year)) continue;
    const b = await ensureBalance(tx, event.tenantId, emp, type, year);
    created.push({ code: type.code, entitled: b.entitled });
  }
  if (created.length > 0) {
    await recordAudit(tx, systemAudit(event), {
      action: "leave_balances.seeded",
      entityType: "employee",
      entityId: employeeId,
      after: { year, balances: created },
    });
  }
}

/**
 * `EmployeeExited {employeeId, leftOn}`: cancels every pending request and every approved one that
 * starts after `leftOn` (balances released, `LeaveCancelled` published for approved ones, `cancelled`
 * step and audit row with a null actor; `decision_note = 'Employee exited'` on pending requests, while an
 * approved request keeps its approver's note). Approved leave on or before `leftOn` stays, including leave
 * that straddles `leftOn` (kept whole; truncating it is a deferred HR decision). Re-running finds nothing left to cancel.
 */
export async function cancelLeaveOfLeaver(tx: Tx, event: OutboxEvent): Promise<void> {
  const p = exitedPayload.safeParse(event.payload);
  if (!p.success) return ignored(event, EXITED_HANDLER);
  const { employeeId, leftOn } = p.data;
  await lockTenantScope(tx, event.tenantId, leaveLockKey(employeeId));
  const emp = await lockEmployeeForLeave(tx, employeeId);
  if (!emp) return;
  const actor = { audit: systemAudit(event), userId: null, employeeId: null };
  for (const req of await lockRequestsCancelledByExit(tx, employeeId, leftOn)) {
    await cancelLockedRequest(tx, actor, emp, req, {
      note: EXIT_NOTE,
      // An approved request keeps its approver's decision note; the exit reason lives on the step only.
      ...(req.status === "pending" ? { decisionNote: EXIT_NOTE } : {}),
    });
  }
}

/** Registers hrm's event handlers with core's registry. Idempotent (keyed by type and name). */
export function registerHrmEventHandlers(): void {
  registerEventHandler("EmployeeJoined", JOINED_HANDLER, seedBalancesForJoiner);
  registerEventHandler("EmployeeExited", EXITED_HANDLER, cancelLeaveOfLeaver);
}
