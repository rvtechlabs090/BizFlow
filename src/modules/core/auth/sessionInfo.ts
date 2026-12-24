import type { Db } from "../db/client";
import { listUserMemberships } from "./repo/authRepo";
import { resolveSession } from "./session";

export type SessionInfo = {
  sessionId: string;
  userId: string;
  activeTenantId: string | null;
  /** Usable workspaces: active membership in an active business. */
  workspaces: { tenantId: string; tenantName: string }[];
};

/**
 * Resolves a session token for the pre-tenant flows (workspace selection, onboarding, switching).
 * Null when the token is missing/invalid/expired. userId is session-derived.
 */
export async function getSessionInfo(db: Db, token: string | undefined): Promise<SessionInfo | null> {
  if (!token) return null;
  const s = await resolveSession(db, token);
  if (!s) return null;
  const ms = await listUserMemberships(db, s.userId);
  return {
    sessionId: s.sessionId,
    userId: s.userId,
    activeTenantId: s.activeTenantId,
    workspaces: ms
      .filter((m) => m.status === "active" && m.tenantStatus === "active")
      .map((m) => ({ tenantId: m.tenantId, tenantName: m.tenantName })),
  };
}
