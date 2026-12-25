"use server";

import { revalidatePath } from "next/cache";
import { createDesignation, deleteDesignation, updateDesignation } from "@/modules/hrm";
import { runAction, type ActionResult, type FormState } from "../../_lib/actionResult";
import { friendlyFailure } from "../../_lib/errorMessages";
import { formString } from "../../_lib/form";
import { getCtxOrRedirect } from "../../_lib/getCtxOrRedirect";

function designationInput(fd: FormData) {
  const title = formString(fd, "title", 300).trim();
  const level = formString(fd, "level", 20).trim();
  const reportsTo = formString(fd, "reportsToDesignationId", 64);
  return {
    values: { title, level, reportsToDesignationId: reportsTo },
    input: {
      title,
      level: level === "" ? null : Number(level),
      reportsToDesignationId: reportsTo === "" ? null : reportsTo,
    },
  };
}

export async function createDesignationAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const { values, input } = designationInput(fd);
  const r = await runAction(
    async () => {
      await createDesignation(ctx, input);
    },
    { values, message: "Designation created." },
  );
  if (r.ok) revalidatePath("/designations");
  return friendlyFailure(r);
}

export async function updateDesignationAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const designationId = formString(fd, "designationId", 64);
  const { values, input } = designationInput(fd);
  const r = await runAction(
    async () => {
      await updateDesignation(ctx, designationId, input);
    },
    { values, message: "Designation updated." },
  );
  if (r.ok) revalidatePath("/designations");
  return friendlyFailure(r);
}

/** Called from a ConfirmDialog (client), so it returns an ActionResult instead of a FormState. */
export async function deleteDesignationAction(designationId: string): Promise<ActionResult> {
  const ctx = await getCtxOrRedirect();
  const r = await runAction<undefined>(async () => {
    await deleteDesignation(ctx, String(designationId).slice(0, 64));
  });
  if (r.ok) revalidatePath("/designations");
  return friendlyFailure(r);
}
