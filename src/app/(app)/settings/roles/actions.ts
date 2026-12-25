"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { allPermissions, createRole, updateRolePermissions } from "@/modules/core";
import { runAction, type FormState } from "../../../_lib/actionResult";
import { friendlyFailure } from "../../../_lib/errorMessages";
import { formString } from "../../../_lib/form";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";
import { grantsFromForm } from "./grants";

export async function createRoleAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const name = formString(fd, "name", 200);
  const permissions = grantsFromForm(fd, allPermissions);
  const r = await runAction(
    async () => {
      await createRole(ctx, { name, permissions });
    },
    { values: { name } },
  );
  if (!r.ok) return friendlyFailure(r);
  revalidatePath("/settings/roles");
  redirect("/settings/roles");
}

export async function updateRoleAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const roleId = formString(fd, "roleId", 64);
  const permissions = grantsFromForm(fd, allPermissions);
  const r = await runAction(
    async () => {
      await updateRolePermissions(ctx, roleId, permissions);
    },
    { message: "Role permissions saved." },
  );
  if (r.ok) revalidatePath("/settings/roles");
  return friendlyFailure(r);
}
