"use server";

import { redirect } from "next/navigation";
import { getAppDb } from "@/modules/core";
import { platformLogin } from "@/modules/platform";
import { toActionFailure, type FormState } from "../../../_lib/actionResult";
import { formString } from "../../../_lib/form";
import { setPlatformCookie } from "../../../_lib/platformSession";
import { getRequestMeta } from "../../../_lib/request";

const GENERIC = "Invalid email or password.";

export async function platformLoginAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const email = formString(fd, "email", 400).trim();
  const password = formString(fd, "password", 1024);
  const values = { email };
  if (!email || !password) return { ok: false, message: GENERIC, values };
  const meta = await getRequestMeta();
  let result;
  try {
    result = await platformLogin(getAppDb(), { email, password, ip: meta.ip, userAgent: meta.userAgent });
  } catch (err) {
    const failure = toActionFailure(err);
    if (!failure) throw err;
    return { ...failure, values };
  }
  if (!result.ok) return { ok: false, message: GENERIC, values };
  await setPlatformCookie(result.token);
  redirect("/platform/tenants");
}
