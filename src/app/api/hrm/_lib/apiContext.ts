import "server-only";
import { env } from "@/lib/env";
import { getAppDb, loadRequestContext, sessionCookieOptions, type RequestContext } from "@/modules/core";
import "../../../_lib/bootstrap";
import { extractClientIp, sanitizeRequestId } from "../../../_lib/clientIp";
import { cookieValue } from "./fileResponse";

/** Request context for a route handler: like `getCtxOrRedirect`, but errors propagate (no redirects). */
export function loadApiContext(req: Request): Promise<RequestContext> {
  const token = cookieValue(req.headers.get("cookie"), sessionCookieOptions("tenant").name);
  return loadRequestContext(getAppDb(), token, {
    ip: extractClientIp(req.headers.get("x-forwarded-for"), env.TRUSTED_PROXY_COUNT),
    requestId: sanitizeRequestId(req.headers.get("x-request-id")),
  });
}
