import "server-only";
import { headers } from "next/headers";
import { env } from "@/lib/env";
import { trustedPathname } from "./loginRedirect";
import { extractClientIp, sanitizeRequestId } from "./clientIp";

export type RequestMeta = { ip: string; requestId: string; userAgent: string };

/**
 * Client ip (trusted-proxy aware, see `extractClientIp`), request id and user agent. The ip feeds
 * throttles and audit, so it must not be client-spoofable.
 */
export async function getRequestMeta(): Promise<RequestMeta> {
  const h = await headers();
  const ip = extractClientIp(h.get("x-forwarded-for"), env.TRUSTED_PROXY_COUNT);
  const requestId = sanitizeRequestId(h.get("x-request-id"));
  const userAgent = (h.get("user-agent") ?? "").slice(0, 255);
  return { ip, requestId, userAgent };
}

/** Path + query of the current request, as stamped by `proxy.ts` (never client-supplied). */
export async function getRequestPath(): Promise<string | null> {
  const h = await headers();
  return trustedPathname((n) => h.get(n));
}
