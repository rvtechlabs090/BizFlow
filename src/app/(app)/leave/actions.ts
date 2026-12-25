"use server";

import { revalidatePath } from "next/cache";
import {
  adjustBalance,
  cancelLeave,
  decideLeave,
  getEmployeeBalances,
  getMyBalances,
  openLeaveYear,
  previewLeaveDays,
  previewLeaveYear,
  type LeaveYearPreview,
  type LeaveYearResult,
  applyLeave,
  type LeaveDaysPreview,
} from "@/modules/hrm";
import { runAction, type ActionResult, type FormState } from "../../_lib/actionResult";
import { friendlyFailure } from "../../_lib/errorMessages";
import { formString } from "../../_lib/form";
import { getCtxOrRedirect } from "../../_lib/getCtxOrRedirect";
import { isUuid, parseApplyForm } from "./_components/helpers";

const notFoundFailure = (what: string): ActionResult<never> => ({ ok: false, message: `${what} not found.`, code: "NOT_FOUND" });

function revalidateLeave() {
  revalidatePath("/leave");
  revalidatePath("/leave/approvals");
  revalidatePath("/leave/calendar");
  revalidatePath("/leave/balances");
}

export async function applyLeaveAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const { values, input } = parseApplyForm((k) => formString(fd, k, 600));
  const r = await runAction(
    async () => {
      await applyLeave(ctx, input);
    },
    { values, message: "Leave request submitted." },
  );
  if (r.ok) revalidateLeave();
  return friendlyFailure(r);
}

export type PreviewData = LeaveDaysPreview & { available: number | null; unlimited: boolean };

/**
 * Hint for the apply form: the server-computed working days plus the balance still available for the chosen
 * type. The same rules run again when the request is submitted.
 */
export async function previewLeaveAction(input: {
  from: string;
  to: string;
  half: boolean;
  leaveTypeId?: string;
  employeeId?: string;
}): Promise<ActionResult<PreviewData>> {
  const ctx = await getCtxOrRedirect();
  const from = String(input?.from ?? "").slice(0, 10);
  const to = String(input?.to ?? "").slice(0, 10) || from;
  const typeId = String(input?.leaveTypeId ?? "").slice(0, 64);
  const employeeId = String(input?.employeeId ?? "").slice(0, 64);
  const r = await runAction<PreviewData>(async () => {
    const p = await previewLeaveDays(ctx, { from, to, half: !!input?.half });
    let available: number | null = null;
    let unlimited = false;
    if (isUuid(typeId)) {
      try {
        const year = Number(from.slice(0, 4));
        const balances =
          employeeId && employeeId !== ctx.employeeId ? await getEmployeeBalances(ctx, employeeId, year) : await getMyBalances(ctx, year);
        const b = balances.find((x) => x.leaveTypeId === typeId);
        if (b) {
          available = b.available;
          unlimited = !b.paid || b.allowNegative;
        }
      } catch {
        // The hint is optional: no balance read permission or an unknown employee just hides it.
      }
    }
    return { ...p, available, unlimited };
  });
  return friendlyFailure(r);
}

/** Approve or reject. Rejecting needs a note of at least 3 characters. */
export async function decideLeaveAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const id = formString(fd, "requestId", 64);
  const decision = formString(fd, "decision", 8);
  const note = formString(fd, "note", 600).trim();
  if (!isUuid(id)) return notFoundFailure("Leave request");
  const values = { note };
  if (decision === "reject" && note.length < 3) {
    return { ok: false, message: "Please correct the highlighted fields.", fieldErrors: { note: "Enter a reason of at least 3 characters" }, values };
  }
  const r = await runAction(
    async () => {
      await decideLeave(ctx, id, { decision, note: note || undefined });
    },
    { values, message: decision === "approve" ? "Request approved." : "Request rejected." },
  );
  if (r.ok) revalidateLeave();
  const f = friendlyFailure(r);
  if (!f.ok && f.code === "EMPLOYEE_EXITED") {
    return { ...f, message: "This employee has left, so the request can no longer be approved. You can still reject it." };
  }
  return f;
}

export async function cancelLeaveAction(requestId: string): Promise<ActionResult> {
  const ctx = await getCtxOrRedirect();
  const id = String(requestId).slice(0, 64);
  if (!isUuid(id)) return notFoundFailure("Leave request");
  const r = await runAction<undefined>(async () => {
    await cancelLeave(ctx, id, {});
  });
  if (r.ok) revalidateLeave();
  return friendlyFailure(r);
}

export async function adjustBalanceAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const employeeId = formString(fd, "employeeId", 64);
  const leaveTypeId = formString(fd, "leaveTypeId", 64);
  if (!isUuid(employeeId)) return notFoundFailure("Employee");
  if (!isUuid(leaveTypeId)) return notFoundFailure("Leave type");
  const values = { delta: formString(fd, "delta", 16).trim(), note: formString(fd, "note", 600).trim() };
  const year = Number(formString(fd, "year", 8));
  const delta = values.delta === "" ? NaN : Number(values.delta);
  const r = await runAction(
    async () => {
      await adjustBalance(ctx, employeeId, leaveTypeId, year, delta, values.note);
    },
    { values, message: "Balance adjusted." },
  );
  if (r.ok) revalidateLeave();
  return friendlyFailure(r);
}

const yearOf = (v: unknown) => Number(String(v).slice(0, 4));

/** Read-only plan for opening a leave year (needs `hrm.leave.manage` at all scope; the service checks). */
export async function previewLeaveYearAction(year: number): Promise<ActionResult<LeaveYearPreview>> {
  const ctx = await getCtxOrRedirect();
  const y = yearOf(year);
  return friendlyFailure(await runAction<LeaveYearPreview>(() => previewLeaveYear(ctx, y)));
}

export async function openLeaveYearAction(year: number): Promise<ActionResult<LeaveYearResult>> {
  const ctx = await getCtxOrRedirect();
  const y = yearOf(year);
  const r = await runAction<LeaveYearResult>(async () => openLeaveYear(ctx, y));
  if (r.ok) revalidateLeave();
  return friendlyFailure(r);
}
