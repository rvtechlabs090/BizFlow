"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { getAppDb, getSessionInfo, revokeSession, setActiveTenant } from "@/modules/core";
import { toActionFailure, type ActionResult } from "../_lib/actionResult";
import { formString } from "../_lib/form";
import { safeRedirectTarget } from "../_lib/safeRedirect";
import { clearSessionCookie, getSessionToken } from "../_lib/session";

/** Revokes the current session, clears the cookie and goes to /login. */
export async function logoutAction(): Promise<void> {
  const token = await getSessionToken();
  const info = await getSessionInfo(getAppDb(), token);
  if (info) await revokeSession(getAppDb(), info.sessionId);
  await clearSessionCookie();
  redirect("/login");
}

const tenantIdSchema = z.uuid();

/**
 * Switches the session's active workspace. Core verifies the caller holds an active membership in
 * an active business (the tenant id is only a request to switch, never trusted on its own).
 */
export async function switchWorkspace(tenantId: string): Promise<ActionResult> {
  const parsed = tenantIdSchema.safeParse(tenantId);
  if (!parsed.success) return { ok: false, message: "Choose a valid workspace." };
  const info = await getSessionInfo(getAppDb(), await getSessionToken());
  if (!info) redirect("/login");
  try {
    await setActiveTenant(getAppDb(), info.sessionId, parsed.data);
  } catch (err) {
    if (!toActionFailure(err)) throw err;
    // The internal error code stays server-side.
    return { ok: false, message: "You cannot switch to that workspace." };
  }
  return { ok: true };
}

/** Form variant for server-rendered pages (/select-workspace, /suspended). */
export async function switchWorkspaceFormAction(formData: FormData): Promise<void> {
  const r = await switchWorkspace(formString(formData, "tenantId", 64));
  if (r.ok) redirect(safeRedirectTarget(formString(formData, "next", 2048)));
  redirect("/select-workspace");
}
