import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ForbiddenError, UnauthenticatedError } from "@/lib/errors";
import { getAppDb, sessionCookieOptions } from "@/modules/core";
import { resolvePlatformActor, type PlatformActor } from "@/modules/platform";
import { getRequestMeta } from "./request";

/** Platform staff use their own cookie (`__Host-bizos_platform` in production); never the tenant one. */
export async function getPlatformToken(): Promise<string | undefined> {
  return (await cookies()).get(sessionCookieOptions("platform").name)?.value;
}

export async function setPlatformCookie(token: string): Promise<void> {
  const { name, ...opts } = sessionCookieOptions("platform");
  (await cookies()).set(name, token, opts);
}

export async function clearPlatformCookie(): Promise<void> {
  const { name, ...opts } = sessionCookieOptions("platform");
  (await cookies()).set(name, "", { ...opts, maxAge: 0 });
}

export const PLATFORM_LOGIN_PATH = "/platform/login";

/**
 * The authenticated platform actor of this request, or a redirect to the platform login. A tenant
 * user (or any account without an active platform role) is treated exactly like an anonymous visitor.
 */
export async function getPlatformActorOrRedirect(): Promise<PlatformActor> {
  const meta = await getRequestMeta();
  try {
    return await resolvePlatformActor(getAppDb(), await getPlatformToken(), meta);
  } catch (err) {
    if (err instanceof UnauthenticatedError || err instanceof ForbiddenError) redirect(PLATFORM_LOGIN_PATH);
    throw err;
  }
}
