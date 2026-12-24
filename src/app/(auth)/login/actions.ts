"use server";

import { redirect } from "next/navigation";
import { getAppDb, login } from "@/modules/core";
import { toActionFailure, type FormState } from "../../_lib/actionResult";
import { formString } from "../../_lib/form";
import { getRequestMeta } from "../../_lib/request";
import { safeRedirectTarget } from "../../_lib/safeRedirect";
import { setSessionCookie } from "../../_lib/session";

const GENERIC = "Invalid email or password.";

export async function loginAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const email = formString(formData, "email", 400).trim();
  const password = formString(formData, "password", 1024);
  const next = formString(formData, "next", 2048);
  const values = { email };
  if (!email || !password) return { ok: false, message: GENERIC, values };

  const meta = await getRequestMeta();
  let result;
  try {
    result = await login(getAppDb(), { email, password, ip: meta.ip, userAgent: meta.userAgent });
  } catch (err) {
    const failure = toActionFailure(err);
    if (!failure) throw err;
    return { ...failure, values };
  }
  if (!result.ok) return { ok: false, message: GENERIC, values };

  await setSessionCookie(result.token);
  // Core already activates the tenant when the user has exactly one usable membership.
  if (result.memberships.length === 0) redirect("/onboarding");
  if (result.memberships.length > 1) redirect("/select-workspace");
  redirect(safeRedirectTarget(next));
}
