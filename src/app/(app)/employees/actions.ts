"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  addEmergencyContact,
  createEmployee,
  deleteDocument,
  removeEmergencyContact,
  removeEmployeePhoto,
  setEmployeePhoto,
  updateEmployee,
  uploadDocument,
} from "@/modules/hrm";
import { runAction, type ActionResult, type FormState } from "../../_lib/actionResult";
import { friendlyFailure } from "../../_lib/errorMessages";
import { formString } from "../../_lib/form";
import { getCtxOrRedirect } from "../../_lib/getCtxOrRedirect";
import { ORG_KEYS, SENSITIVE_KEYS, buildUpdateInput, isUuid } from "./_components/helpers";

const notFoundFailure = (): ActionResult => ({ ok: false, message: "Employee not found.", code: "NOT_FOUND" });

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

function readEmployeeForm(fd: FormData) {
  const values: Record<string, string> = {};
  for (const k of TEXT_KEYS) values[k] = formString(fd, k, MAX_LEN[k] ?? 100).trim();
  const employeeNo = formString(fd, "employeeNo", 30).trim();
  const effectiveOn = formString(fd, "effectiveOn", 10).trim();
  return { values, employeeNo, effectiveOn };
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
  if (!isUuid(employeeId)) return notFoundFailure();
  const { values, effectiveOn } = readEmployeeForm(fd);
  const original: Record<string, string> = {};
  for (const k of ORG_KEYS) {
    original[k] = formString(fd, `original_${k}`, 64);
  }
  const r = await runAction(
    async () => {
      await updateEmployee(
        ctx,
        employeeId,
        buildUpdateInput(values, original, ctx.permissions.has("hrm.employee.sensitive.read"), TEXT_KEYS),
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
  if (!isUuid(employeeId)) return notFoundFailure();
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
  if (!isUuid(eid) || !isUuid(contactId)) return notFoundFailure();
  const r = await runAction<undefined>(async () => {
    await removeEmergencyContact(ctx, eid, String(contactId).slice(0, 64));
  });
  if (r.ok) revalidatePath(`/employees/${eid}`);
  return friendlyFailure(r);
}

// --- Photos and documents (Phase 2A Task 8) ---
const FILE_READ_LIMIT = 6_000_000;

/** The uploaded file of `fd`, or a failure result when missing/too large to read. */
async function readUpload(fd: FormData): Promise<{ data: Buffer; originalName: string } | ActionResult> {
  const f = fd.get("file");
  if (!(f instanceof File) || f.size === 0) return { ok: false, message: "Choose a file first.", fieldErrors: { file: "Choose a file first." } };
  if (f.size > FILE_READ_LIMIT) return { ok: false, message: "The file is too large.", fieldErrors: { file: "The file is too large." } };
  return { data: Buffer.from(await f.arrayBuffer()), originalName: f.name };
}
const isFailure = (u: { data: Buffer; originalName: string } | ActionResult): u is ActionResult => "ok" in u;

export async function setEmployeePhotoAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const employeeId = formString(fd, "employeeId", 64);
  if (!isUuid(employeeId)) return notFoundFailure();
  const upload = await readUpload(fd);
  if (isFailure(upload)) return friendlyFailure(upload);
  const r = await runAction(
    async () => {
      await setEmployeePhoto(ctx, employeeId, upload);
    },
    { message: "Photo updated." },
  );
  if (r.ok) revalidatePath(`/employees/${employeeId}`);
  return friendlyFailure(r);
}

export async function removeEmployeePhotoAction(employeeId: string): Promise<ActionResult> {
  const ctx = await getCtxOrRedirect();
  const eid = String(employeeId).slice(0, 64);
  if (!isUuid(eid)) return notFoundFailure();
  const r = await runAction<undefined>(async () => {
    await removeEmployeePhoto(ctx, eid);
  });
  if (r.ok) revalidatePath(`/employees/${eid}`);
  return friendlyFailure(r);
}

export async function uploadDocumentAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const employeeId = formString(fd, "employeeId", 64);
  if (!isUuid(employeeId)) return notFoundFailure();
  const values = { type: formString(fd, "type", 30), title: formString(fd, "title", 300).trim() };
  const upload = await readUpload(fd);
  if (isFailure(upload)) return friendlyFailure({ ...upload, values } as ActionResult);
  const r = await runAction(
    async () => {
      await uploadDocument(ctx, employeeId, { ...values, visibleToEmployee: fd.get("visibleToEmployee") === "on" }, upload);
    },
    { values, message: "Document uploaded." },
  );
  if (r.ok) revalidatePath(`/employees/${employeeId}`);
  return friendlyFailure(r);
}

export async function deleteDocumentAction(employeeId: string, documentId: string): Promise<ActionResult> {
  const ctx = await getCtxOrRedirect();
  const eid = String(employeeId).slice(0, 64);
  const did = String(documentId).slice(0, 64);
  if (!isUuid(eid) || !isUuid(did)) return notFoundFailure();
  const r = await runAction<undefined>(async () => {
    await deleteDocument(ctx, did);
  });
  if (r.ok) revalidatePath(`/employees/${eid}`);
  return friendlyFailure(r);
}
// --- end Photos and documents ---
