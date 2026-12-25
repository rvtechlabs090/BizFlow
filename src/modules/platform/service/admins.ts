import { createPlatformAdminUser, reissuePlatformAdminToken, type Db } from "@/modules/core";

/**
 * Creates the first (or another) Super Admin. Refuses to touch an existing user
 * (`{ created: false }`). The returned one-time link is for the operator's stdout only; callers
 * must never log it elsewhere.
 */
export async function createPlatformAdmin(
  db: Db,
  input: { email: string; name: string },
): Promise<{ created: true; userId: string; link: string; expiresAt: Date } | { created: false }> {
  return createPlatformAdminUser(db, { ...input, role: "super_admin" });
}

/** New password-set link for an admin who has not set a password yet; `{reissued:false}` otherwise. */
export function reissuePlatformAdminLink(
  db: Db,
  email: string,
): Promise<{ reissued: true; link: string; expiresAt: Date } | { reissued: false }> {
  return reissuePlatformAdminToken(db, email);
}
