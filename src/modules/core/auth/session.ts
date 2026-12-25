import { ForbiddenError } from "@/lib/errors";
import { env } from "@/lib/env";
import type { Db } from "../db/client";
import { generateToken, hashToken } from "./tokens";
import {
  findSessionByHash,
  findSessionUserId,
  insertSession,
  listUserMemberships,
  revokeSessionById,
  revokeSessionsForUser,
  setSessionActiveTenant,
  touchSession,
  type SessionKind,
} from "./repo/authRepo";

export type { SessionKind };

export const IDLE_TIMEOUT_MS = 8 * 3_600_000;
export const ABSOLUTE_TIMEOUT_MS = 14 * 24 * 3_600_000;
export const TOUCH_INTERVAL_MS = 60_000;

export interface CreateSessionInput {
  userId: string;
  tenantId: string | null;
  kind?: SessionKind;
  ip: string;
  userAgent: string;
}

export async function createSession(
  db: Db,
  input: CreateSessionInput,
  now: () => Date = () => new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  const at = now();
  const { token, hash } = generateToken();
  const expiresAt = new Date(at.getTime() + ABSOLUTE_TIMEOUT_MS);
  await insertSession(db, {
    tokenHash: hash,
    userId: input.userId,
    kind: input.kind ?? "tenant",
    activeTenantId: input.tenantId,
    expiresAt,
    lastSeenAt: at,
    ip: input.ip,
    userAgent: input.userAgent,
  });
  return { token, expiresAt };
}

export async function resolveSession(
  db: Db,
  token: string,
  opts: { kind?: SessionKind; now?: () => Date } = {},
): Promise<{ sessionId: string; userId: string; activeTenantId: string | null } | null> {
  const at = (opts.now ?? (() => new Date()))();
  const s = await findSessionByHash(db, hashToken(token));
  if (!s || s.revokedAt || s.userStatus !== "active") return null;
  if (s.kind !== (opts.kind ?? "tenant")) return null;
  if (s.expiresAt.getTime() <= at.getTime()) return null;
  if (s.lastSeenAt.getTime() + IDLE_TIMEOUT_MS <= at.getTime()) return null;
  if (at.getTime() - s.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    await touchSession(db, s.sessionId, at);
  }
  return { sessionId: s.sessionId, userId: s.userId, activeTenantId: s.activeTenantId };
}

export async function revokeSession(
  db: Db,
  sessionId: string,
  now: () => Date = () => new Date(),
): Promise<void> {
  await revokeSessionById(db, sessionId, now());
}

export async function revokeAllForUser(
  db: Db,
  userId: string,
  now: () => Date = () => new Date(),
): Promise<void> {
  await revokeSessionsForUser(db, userId, now());
}

/** Switches the session's active tenant; the user must hold an active membership in an active tenant. */
export async function setActiveTenant(db: Db, sessionId: string, tenantId: string): Promise<void> {
  const userId = await findSessionUserId(db, sessionId);
  if (!userId) throw new ForbiddenError();
  // userId is session-derived, never request input.
  const ms = await listUserMemberships(db, userId);
  const ok = ms.some(
    (m) => m.tenantId === tenantId && m.status === "active" && m.tenantStatus === "active",
  );
  if (!ok) throw new ForbiddenError();
  await setSessionActiveTenant(db, sessionId, tenantId);
}

export interface SessionCookieOptions {
  name: string;
  httpOnly: true;
  secure: boolean;
  sameSite: "lax";
  path: "/";
  maxAge: number;
}

/**
 * Cookie attributes for the Next layer. The `__Host-` prefix requires Secure + Path=/, which
 * browsers reject over plain http, so when not secure (development) the prefix is dropped
 * (`bizos_session` / `bizos_platform`). `secure` defaults to `NODE_ENV === "production"`.
 */
export function sessionCookieOptions(
  kind: SessionKind,
  secure: boolean = env.NODE_ENV === "production",
): SessionCookieOptions {
  const base = kind === "platform" ? "bizos_platform" : "bizos_session";
  return {
    name: secure ? `__Host-${base}` : base,
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: ABSOLUTE_TIMEOUT_MS / 1000,
  };
}
