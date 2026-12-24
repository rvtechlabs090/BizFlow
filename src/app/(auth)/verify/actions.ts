"use server";

import { redirect } from "next/navigation";
import { getAppDb, verifyEmail } from "@/modules/core";
import type { FormState } from "../../_lib/actionResult";
import { formString } from "../../_lib/form";

/** Consumes the verification token on POST (a link scanner that only GETs the page cannot burn it). */
export async function verifyAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const token = formString(formData, "token", 600);
  const r = await verifyEmail(getAppDb(), token);
  if (!r.ok) return { ok: false, message: "This verification link is invalid or has expired." };
  redirect("/login?verified=1");
}
