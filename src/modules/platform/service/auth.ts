import { ForbiddenError, UnauthenticatedError } from "@/lib/errors";
import {
  getPlatformRole,
  login,
  resolveSession,
  type Db,
  type LoginDeps,
  type PlatformRole,
} from "@/modules/core";

/** The authenticated platform staff member behind a request. Never built from client input. */
export type PlatformActor = {
  userId: string;
  platformRole: PlatformRole;
  ip: string;
  requestId: string;
};

export const PLATFORM_FORBIDDEN = "PLATFORM_FORBIDDEN";
const forbidden = () => new ForbiddenError(PLATFORM_FORBIDDEN, "Platform access denied");

/**
 * Resolves a PLATFORM-kind session (a tenant-kind token never resolves) to an actor. The role is
 * read fresh on every call (deactivating an admin takes effect on the next request).
 * UnauthenticatedError for a missing/invalid session; ForbiddenError(PLATFORM_FORBIDDEN) when the
 * user holds no active platform role.
 */
export async function resolvePlatformActor(
  db: Db,
  sessionToken: string | undefined,
  meta: { ip: string; requestId: string },
): Promise<PlatformActor> {
  if (!sessionToken) throw new UnauthenticatedError();
  const session = await resolveSession(db, sessionToken, { kind: "platform" });
  if (!session) throw new UnauthenticatedError();
  const platformRole = await getPlatformRole(db, session.userId);
  if (!platformRole) throw forbidden();
  return { userId: session.userId, platformRole, ip: meta.ip, requestId: meta.requestId };
}

export type PlatformLoginResult = { ok: true; token: string } | { ok: false };

/**
 * Opens a platform session (cookie `__Host-bizos_platform`, see sessionCookieOptions('platform')).
 * Same throttling and generic `{ ok: false }` as tenant login, whether the account is unknown, has
 * a wrong password, is a tenant-only user or an inactive admin: it never reveals who is staff.
 */
export async function platformLogin(
  db: Db,
  input: { email: string; password: string; ip: string; userAgent: string },
  deps: Omit<LoginDeps, "sessionKind"> = {},
): Promise<PlatformLoginResult> {
  const r = await login(db, input, { ...deps, sessionKind: "platform" });
  return r.ok ? { ok: true, token: r.token } : { ok: false };
}

