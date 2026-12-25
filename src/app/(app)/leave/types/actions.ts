"use server";

import { revalidatePath } from "next/cache";
import {
  activateLeaveType,
  createLeaveType,
  deactivateLeaveType,
  deletePolicy,
  seedLeaveTemplate,
  updateHrmSettings,
  updateLeaveType,
  upsertPolicy,
} from "@/modules/hrm";
import { runAction, type ActionResult, type FormState } from "../../../_lib/actionResult";
import { friendlyFailure } from "../../../_lib/errorMessages";
import { formString } from "../../../_lib/form";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";

const PATH = "/leave/types";
const num = (v: string): number => (v.trim() === "" ? NaN : Number(v));
const numOrNull = (v: string): number | null => (v.trim() === "" ? null : Number(v));

function typeInput(fd: FormData) {
  const v = {
    name: formString(fd, "name", 300).trim(),
    code: formString(fd, "code", 100).trim(),
    paid: formString(fd, "paid", 8),
    accrualMethod: formString(fd, "accrualMethod", 16),
    annualDays: formString(fd, "annualDays", 16),
    carryForwardMax: formString(fd, "carryForwardMax", 16),
    requiresDocumentAfterDays: formString(fd, "requiresDocumentAfterDays", 16),
    halfDayAllowed: formString(fd, "halfDayAllowed", 8),
    allowNegative: formString(fd, "allowNegative", 8),
    sortOrder: formString(fd, "sortOrder", 16),
  };
  const fields = {
    name: v.name,
    paid: v.paid === "on",
    accrualMethod: v.accrualMethod,
    annualDays: num(v.annualDays),
    carryForwardMax: num(v.carryForwardMax),
    requiresDocumentAfterDays: numOrNull(v.requiresDocumentAfterDays),
    halfDayAllowed: v.halfDayAllowed === "on",
    allowNegative: v.allowNegative === "on",
    sortOrder: v.sortOrder === "" ? 0 : Number(v.sortOrder),
  };
  return { values: v, fields, code: v.code };
}

export async function createLeaveTypeAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const { values, fields, code } = typeInput(fd);
  const r = await runAction(
    async () => {
      await createLeaveType(ctx, { ...fields, code });
    },
    { values, message: "Leave type created." },
  );
  if (r.ok) revalidatePath(PATH);
  return friendlyFailure(r);
}

export async function updateLeaveTypeAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const id = formString(fd, "leaveTypeId", 64);
  const { values, fields } = typeInput(fd);
  const r = await runAction(
    async () => {
      await updateLeaveType(ctx, id, fields);
    },
    { values, message: "Leave type updated." },
  );
  if (r.ok) revalidatePath(PATH);
  return friendlyFailure(r);
}

export async function setLeaveTypeActiveAction(leaveTypeId: string, active: boolean): Promise<ActionResult> {
  const ctx = await getCtxOrRedirect();
  const id = String(leaveTypeId).slice(0, 64);
  const r = await runAction<undefined>(async () => {
    if (active) await activateLeaveType(ctx, id);
    else await deactivateLeaveType(ctx, id);
  });
  if (r.ok) revalidatePath(PATH);
  return friendlyFailure(r);
}

export async function upsertPolicyAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const id = formString(fd, "leaveTypeId", 64);
  const values = {
    employmentType: formString(fd, "employmentType", 16),
    minTenureMonths: formString(fd, "minTenureMonths", 8),
    days: formString(fd, "days", 8),
  };
  const r = await runAction(
    async () => {
      await upsertPolicy(ctx, id, {
        employmentType: values.employmentType === "" ? null : values.employmentType,
        minTenureMonths: values.minTenureMonths === "" ? 0 : Number(values.minTenureMonths),
        days: num(values.days),
      });
    },
    { values, message: "Policy saved." },
  );
  if (r.ok) revalidatePath(PATH);
  return friendlyFailure(r);
}

export async function deletePolicyAction(policyId: string): Promise<ActionResult> {
  const ctx = await getCtxOrRedirect();
  const r = await runAction<undefined>(async () => {
    await deletePolicy(ctx, String(policyId).slice(0, 64));
  });
  if (r.ok) revalidatePath(PATH);
  return friendlyFailure(r);
}

export async function updateSettingsAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const days = fd.getAll("weeklyOffDays").map((v) => Number(typeof v === "string" ? v : NaN));
  const r = await runAction(
    async () => {
      await updateHrmSettings(ctx, { weeklyOffDays: days });
    },
    { message: "Weekly off days saved." },
  );
  if (r.ok) revalidatePath(PATH);
  return friendlyFailure(r);
}

export async function seedTemplateAction(): Promise<ActionResult> {
  const ctx = await getCtxOrRedirect();
  const r = await runAction<undefined>(async () => {
    await seedLeaveTemplate(ctx);
  });
  if (r.ok) revalidatePath(PATH);
  return friendlyFailure(r);
}
