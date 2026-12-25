"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  addEmergencyContact,
  createEmployee,
  removeEmergencyContact,
  updateEmployee,
} from "@/modules/hrm";
import { runAction, type ActionResult, type FormState } from "../../_lib/actionResult";
import { friendlyFailure } from "../../_lib/errorMessages";
import { formString } from "../../_lib/form";
import { getCtxOrRedirect } from "../../_lib/getCtxOrRedirect";

const SENSITIVE_KEYS = ["nic", "dob", "bankName", "bankBranch", "bankAccountNo"] as const;
const TEXT_KEYS = [
  "firstName",
  "lastName",
  "email",
  "phone",
  "address",
  "gender",
  "maritalStatus",
  "departmentId",
  "designationId",
  "branchId",
  "managerEmployeeId",
  "employmentType",
  "joinedOn",
  "probationEndsOn",
  ...SENSITIVE_KEYS,
] as const;
const MAX_LEN: Record<string, number> = { address: 500, email: 254, bankName: 120, bankBranch: 120, bankAccountNo: 40 };
/** Keys that must stay a value (cannot be cleared to null). */
const REQUIRED = new Set(["firstName", "lastName", "employmentType", "joinedOn"]);

function readEmployeeForm(fd: FormData) {
  const values: Record<string, string> = {};
  for (const k of TEXT_KEYS) values[k] = formString(fd, k, MAX_LEN[k] ?? 100).trim();
  const employeeNo = formString(fd, "employeeNo", 30).trim();
  const effectiveOn = formString(fd, "effectiveOn", 10).trim();
  return { values: { ...values, employeeNo, effectiveOn }, employeeNo, effectiveOn };
}

/** Create: empty optional fields are omitted. */
function createInput(values: Record<string, string>, employeeNo: string, canSensitive: boolean) {
  const input: Record<string, string> = {};
  for (const k of TEXT_KEYS) {
    if (!canSensitive && (SENSITIVE_KEYS as readonly string[]).includes(k)) continue;
    if (values[k] !== "") input[k] = values[k]!;
  }
  if (employeeNo) input.employeeNo = employeeNo;
  return input;
}

/** Update: empty optional fields clear the column. Sensitive keys are sent only to holders. */
function updateInputFrom(values: Record<string, string>, canSensitive: boolean) {
  const input: Record<string, string | null> = {};
  for (const k of TEXT_KEYS) {
    if (!canSensitive && (SENSITIVE_KEYS as readonly string[]).includes(k)) continue;
    const v = values[k]!;
    input[k] = v === "" && !REQUIRED.has(k) ? null : v;
  }
  return input;
}

export async function createEmployeeAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const { values, employeeNo } = readEmployeeForm(fd);
  const r = await runAction<{ id: string }>(
    async () => {
      const e = await createEmployee(ctx, createInput(values, employeeNo, ctx.permissions.has("hrm.employee.sensitive.read")));
      return { id: e.id };
    },
    { values, message: "Employee created." },
  );
  if (r.ok && r.data) {
    revalidatePath("/employees");
    redirect(`/employees/${r.data.id}`);
  }
  return friendlyFailure(r);
}

export async function updateEmployeeAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const employeeId = formString(fd, "employeeId", 64);
  const { values, effectiveOn } = readEmployeeForm(fd);
  const r = await runAction(
    async () => {
      await updateEmployee(
        ctx,
        employeeId,
        updateInputFrom(values, ctx.permissions.has("hrm.employee.sensitive.read")),
        effectiveOn ? { effectiveOn } : {},
      );
    },
    { values, message: "Employee updated." },
  );
  if (r.ok) {
    revalidatePath("/employees");
    revalidatePath(`/employees/${employeeId}`);
    redirect(`/employees/${employeeId}`);
  }
  return friendlyFailure(r);
}

export async function addEmergencyContactAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const employeeId = formString(fd, "employeeId", 64);
  const values = {
    name: formString(fd, "name", 200).trim(),
    relationship: formString(fd, "relationship", 100).trim(),
    phone: formString(fd, "phone", 40).trim(),
  };
  const r = await runAction(
    async () => {
      await addEmergencyContact(ctx, employeeId, values);
    },
    { values, message: "Emergency contact added." },
  );
  if (r.ok) revalidatePath(`/employees/${employeeId}`);
  return friendlyFailure(r);
}

/** Called from a ConfirmDialog (client), so it returns an ActionResult. */
export async function removeEmergencyContactAction(employeeId: string, contactId: string): Promise<ActionResult> {
  const ctx = await getCtxOrRedirect();
  const eid = String(employeeId).slice(0, 64);
  const r = await runAction<undefined>(async () => {
    await removeEmergencyContact(ctx, eid, String(contactId).slice(0, 64));
  });
  if (r.ok) revalidatePath(`/employees/${eid}`);
  return friendlyFailure(r);
}
