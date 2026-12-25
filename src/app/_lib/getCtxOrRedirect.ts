import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { ForbiddenError, UnauthenticatedError } from "@/lib/errors";
import { getAppDb, getSessionInfo, loadRequestContext, type RequestContext } from "@/modules/core";
import "./bootstrap";
import { buildLoginUrl, buildSelectWorkspaceUrl } from "./loginRedirect";
import { getRequestMeta, getRequestPath } from "./request";
import { getSessionToken } from "./session";

/**
 * Request context for `(app)` pages and layouts. Memoised per request (React `cache`), so the layout
 * and the page share one lookup. Never returns without a usable context:
 *
 * - no/invalid/expired session            -> /login?next=<sanitised deep link>
 * - no active tenant or membership gone   -> /onboarding (no workspace; the deep link is not carried)
 *                                            or /select-workspace?next=<sanitised deep link>
 * - tenant or subscription inactive       -> /suspended
 * - any other error is rethrown (error boundary)
 *
 * Pages still call the service they need with this ctx; services enforce permissions.
 */
export const getCtxOrRedirect = cache(async (): Promise<RequestContext> => {
  const token = await getSessionToken();
  const meta = await getRequestMeta();
  try {
    return await loadRequestContext(getAppDb(), token, { ip: meta.ip, requestId: meta.requestId });
  } catch (err) {
    if (err instanceof UnauthenticatedError) redirect(buildLoginUrl(await getRequestPath()));
    if (err instanceof ForbiddenError) {
      if (err.code === "TENANT_INACTIVE" || err.code === "SUBSCRIPTION_INACTIVE") redirect("/suspended");
      if (err.code === "NO_ACTIVE_TENANT" || err.code === "NO_MEMBERSHIP") {
        const info = await getSessionInfo(getAppDb(), token);
        if (!info) redirect(buildLoginUrl(await getRequestPath()));
        redirect(
          info.workspaces.length === 0 ? "/onboarding" : buildSelectWorkspaceUrl(await getRequestPath()),
        );
      }
    }
    throw err;
  }
});
