"use server";

import { revalidatePath } from "next/cache";
import { setModuleEnabled } from "@/modules/core";
import { runAction, type ActionResult } from "../../../_lib/actionResult";
import { friendlyFailure } from "../../../_lib/errorMessages";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";

export async function setModuleEnabledAction(code: string, enabled: boolean): Promise<ActionResult> {
  const ctx = await getCtxOrRedirect();
  const r = await runAction<undefined>(async () => {
    await setModuleEnabled(ctx, String(code).slice(0, 64), enabled === true);
  });
  if (r.ok) {
    // Navigation depends on enabled modules, so refresh the whole app layout.
    revalidatePath("/", "layout");
  }
  return friendlyFailure(r);
}
