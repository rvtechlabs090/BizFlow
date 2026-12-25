"use server";

import { redirect } from "next/navigation";
import { getAppDb, getMailer, resetPassword } from "@/modules/core";
import { toActionFailure, type FormState } from "../../_lib/actionResult";
import { formString } from "../../_lib/form";

/** A weak password is a field error and does NOT consume the token (core validates first). */
export async function resetPasswordAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const token = formString(formData, "token", 600);
  const password = formString(formData, "password", 1024);
  let ok: boolean;
  try {
    ({ ok } = await resetPassword(getAppDb(), token, password, { mailer: getMailer() }));
  } catch (err) {
    const failure = toActionFailure(err);
    if (!failure) throw err;
    return failure;
  }
  if (!ok) return { ok: false, message: "This reset link is invalid or has expired." };
  redirect("/login?reset=1");
}
