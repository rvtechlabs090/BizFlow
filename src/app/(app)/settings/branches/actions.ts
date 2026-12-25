"use server";

import { revalidatePath } from "next/cache";
import { createBranch, updateBranch } from "@/modules/core";
import { runAction, type FormState } from "../../../_lib/actionResult";
import { friendlyFailure } from "../../../_lib/errorMessages";
import { formString } from "../../../_lib/form";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";

function branchInput(fd: FormData) {
  const name = formString(fd, "name", 300).trim();
  const address = formString(fd, "address", 600).trim();
  return {
    values: { name, address },
    input: { name, address: address === "" ? null : address, isHeadOffice: fd.get("isHeadOffice") !== null },
  };
}

export async function createBranchAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const { values, input } = branchInput(fd);
  const r = await runAction(
    async () => {
      await createBranch(ctx, input);
    },
    { values, message: "Branch created." },
  );
  if (r.ok) revalidatePath("/settings/branches");
  return friendlyFailure(r);
}

export async function updateBranchAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const branchId = formString(fd, "branchId", 64);
  const { values, input } = branchInput(fd);
  const r = await runAction(
    async () => {
      await updateBranch(ctx, branchId, input);
    },
    { values, message: "Branch updated." },
  );
  if (r.ok) revalidatePath("/settings/branches");
  return friendlyFailure(r);
}
