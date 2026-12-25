"use server";

import { revalidatePath } from "next/cache";
import { commitEmployeeImport, previewEmployeeImport, type ImportPreview } from "@/modules/hrm";
import { runAction, type ActionResult } from "../../../_lib/actionResult";
import { friendlyFailure } from "../../../_lib/errorMessages";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";

// The service enforces the real 1 MiB limit; this only bounds what we read from the request.
const MAX_CHARS = 1_200_000;

function readInput(fd: FormData): { csv: string; createMissing: boolean } {
  const v = fd.get("csv");
  return { csv: typeof v === "string" ? v.slice(0, MAX_CHARS) : "", createMissing: fd.get("createMissing") === "on" };
}

/** Both actions receive the same file contents (read in the browser) and tick-box. */
export async function previewImportAction(fd: FormData): Promise<ActionResult<ImportPreview>> {
  const ctx = await getCtxOrRedirect();
  const { csv, createMissing } = readInput(fd);
  return friendlyFailure(await runAction(() => previewEmployeeImport(ctx, csv, { createMissing })));
}

export async function commitImportAction(fd: FormData): Promise<ActionResult<{ created: number }>> {
  const ctx = await getCtxOrRedirect();
  const { csv, createMissing } = readInput(fd);
  const r = await runAction(() => commitEmployeeImport(ctx, csv, { createMissing }));
  if (r.ok) {
    revalidatePath("/employees");
    return { ok: true, message: `Imported ${r.data?.created ?? 0} employees.`, data: r.data };
  }
  return friendlyFailure(r);
}
