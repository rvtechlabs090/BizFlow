"use server";

import { revalidatePath } from "next/cache";
import { updateTenantProfile } from "@/modules/core";
import { runAction, type FormState } from "../../../_lib/actionResult";
import { friendlyFailure } from "../../../_lib/errorMessages";
import { formString } from "../../../_lib/form";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";

const TEXT = ["name", "legalName", "country", "currency", "timezone"] as const;
const OPTIONAL = ["brn", "address", "phone", "epfRegNo", "etfRegNo", "taxRef"] as const;

export async function updateBusinessAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const values: Record<string, string> = {};
  for (const k of [...TEXT, ...OPTIONAL, "fiscalYearStart"]) values[k] = formString(fd, k, 600);
  const patch: Record<string, unknown> = {};
  for (const k of TEXT) patch[k] = values[k]!.trim();
  patch.country = values.country!.trim().toUpperCase();
  patch.currency = values.currency!.trim().toUpperCase();
  for (const k of OPTIONAL) patch[k] = values[k]!.trim() === "" ? null : values[k]!.trim();
  patch.fiscalYearStart = Number(values.fiscalYearStart);
  const r = await runAction(
    async () => {
      await updateTenantProfile(ctx, patch);
    },
    { values, message: "Business profile saved." },
  );
  if (r.ok) revalidatePath("/settings/business");
  return friendlyFailure(r);
}
