"use server";

import { redirect } from "next/navigation";
import { getAppDb, getSessionInfo, login, revokeSession } from "@/modules/core";
import { toActionFailure, type FormState } from "../../_lib/actionResult";
import { formString } from "../../_lib/form";
import { getRequestMeta } from "../../_lib/request";
import { buildSelectWorkspaceUrl } from "../../_lib/loginRedirect";
import { safeRedirectTarget } from "../../_lib/safeRedirect";
import { getSessionToken, setSessionCookie } from "../../_lib/session";

const GENERIC = "Invalid email or password.";

export async function loginAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const email = formString(formData, "email", 400).trim();
  const password = formString(formData, "password", 1024);
  const next = formString(formData, "next", 2048);
  const values = { email };
  if (!email || !password) return { ok: false, message: GENERIC, values };

  const meta = await getRequestMeta();
  const previousToken = await getSessionToken();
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
  await revokePreviousSession(previousToken, result.token);
  // Core already activates the tenant when the user has exactly one usable membership.
  if (result.memberships.length === 0) redirect("/onboarding");
  if (result.memberships.length > 1) redirect(buildSelectWorkspaceUrl(next));
  redirect(safeRedirectTarget(next));
}

/** Best-effort: a session token presented with the login request must not outlive the new login. */
async function revokePreviousSession(previous: string | undefined, current: string): Promise<void> {
  if (!previous || previous === current) return;
  try {
    const info = await getSessionInfo(getAppDb(), previous);
    if (info) await revokeSession(getAppDb(), info.sessionId);
  } catch {
    // never block a successful login on cleanup
  }
}
