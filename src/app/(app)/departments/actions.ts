"use server";

import { revalidatePath } from "next/cache";
import { createDepartment, deleteDepartment, updateDepartment } from "@/modules/hrm";
import { runAction, type ActionResult, type FormState } from "../../_lib/actionResult";
import { friendlyFailure } from "../../_lib/errorMessages";
import { formString } from "../../_lib/form";
import { getCtxOrRedirect } from "../../_lib/getCtxOrRedirect";

const orNull = (v: string) => (v === "" ? null : v);

function departmentInput(fd: FormData) {
  const name = formString(fd, "name", 300).trim();
  const code = formString(fd, "code", 100).trim();
  const parentId = formString(fd, "parentId", 64);
  const headEmployeeId = formString(fd, "headEmployeeId", 64);
  const branchId = formString(fd, "branchId", 64);
  return {
    values: { name, code, parentId, headEmployeeId, branchId },
    input: {
      name,
      code: orNull(code),
      parentId: orNull(parentId),
      headEmployeeId: orNull(headEmployeeId),
      branchId: orNull(branchId),
    },
  };
}

export async function createDepartmentAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const { values, input } = departmentInput(fd);
  const r = await runAction(
    async () => {
      await createDepartment(ctx, input);
    },
    { values, message: "Department created." },
  );
  if (r.ok) revalidatePath("/departments");
  return friendlyFailure(r);
}

export async function updateDepartmentAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const departmentId = formString(fd, "departmentId", 64);
  const { values, input } = departmentInput(fd);
  const r = await runAction(
    async () => {
      await updateDepartment(ctx, departmentId, input);
    },
    { values, message: "Department updated." },
  );
  if (r.ok) revalidatePath("/departments");
  return friendlyFailure(r);
}

/** Called from a ConfirmDialog (client), so it returns an ActionResult instead of a FormState. */
export async function deleteDepartmentAction(departmentId: string): Promise<ActionResult> {
  const ctx = await getCtxOrRedirect();
  const r = await runAction<undefined>(async () => {
    await deleteDepartment(ctx, String(departmentId).slice(0, 64));
  });
  if (r.ok) revalidatePath("/departments");
  return friendlyFailure(r);
}
