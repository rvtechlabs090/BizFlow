import "server-only";
import { redirect } from "next/navigation";
import { getAppDb, getSessionInfo, loadRequestContext } from "@/modules/core";
import "./bootstrap";
import { classifyContextFailure, postAuthDestination } from "./landingRules";
import { getRequestMeta } from "./request";
import { getSessionToken } from "./session";

/** Bounces an already-authenticated visitor (valid session) away from /login or /register. */
export async function redirectIfAuthenticated(target?: string): Promise<void> {
  const info = await getSessionInfo(getAppDb(), await getSessionToken());
  if (!info) return;
  const dest = postAuthDestination(info);
  redirect(dest === "/dashboard" && target ? target : dest);
}

/**
 * For /suspended: stays only when the active workspace really is inactive. A healthy workspace goes
 * to the dashboard; a missing session or workspace goes to the matching pre-tenant page.
 */
export async function redirectUnlessSuspended(): Promise<void> {
  const token = await getSessionToken();
  const meta = await getRequestMeta();
  try {
    await loadRequestContext(getAppDb(), token, { ip: meta.ip, requestId: meta.requestId });
  } catch (err) {
    const kind = classifyContextFailure(err);
    if (kind === "inactive") return;
    if (kind === "unauthenticated") redirect("/login");
    if (kind === "no-tenant") {
      const info = await getSessionInfo(getAppDb(), token);
      if (!info) redirect("/login");
      redirect(info.workspaces.length === 0 ? "/onboarding" : "/select-workspace");
    }
    throw err;
  }
  redirect("/dashboard");
}
