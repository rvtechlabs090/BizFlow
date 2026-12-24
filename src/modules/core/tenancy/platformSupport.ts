import { z } from "zod";
import { ConflictError, NotFoundError } from "@/lib/errors";
import { recordPlatformAudit } from "../audit/audit";
import { defaultContextCache, invalidateTenantCache } from "./contextCache";
import type { Db } from "../db/client";
import { RESET_TTL_MS } from "../auth/emailFlows";
import { emailSchema, parseOrThrow } from "../auth/validation";
import { generateToken } from "../auth/tokens";
import { env } from "@/lib/env";
import {
  countTenants,
  findActivePlatformRole,
  findTenantStatus,
  insertPlatformAdminUser,
  listTenantPage,
  lockTenantStatus,
  reissueResetToken,
  setTenantStatusTx,
  tenantStats,
  type PlatformRole,
} from "./repo/platformRepo";

export type { PlatformRole };

/** Platform role of an active platform admin (user active too), else null. Pass a session-derived id. */
export function getPlatformRole(db: Db, userId: string): Promise<PlatformRole | null> {
  return findActivePlatformRole(db, userId);
}

export function getTenantStatus(db: Db, tenantId: string): Promise<string | null> {
  return findTenantStatus(db, tenantId);
}

const adminInput = z.object({ email: emailSchema, name: z.string().trim().min(1).max(120) });

/**
 * Creates a platform admin account: verified, active, NO password; returns a one-time password-set
 * link built on the existing reset-token mechanism (purpose 'reset', RESET_TTL_MS). `{created:false}`
 * when the email already exists (the existing user is never modified).
 */
export async function createPlatformAdminUser(
  db: Db,
  input: { email: string; name: string; role?: PlatformRole },
  now: () => Date = () => new Date(),
): Promise<{ created: true; userId: string; link: string; expiresAt: Date } | { created: false }> {
  const parsed = { data: parseOrThrow(adminInput, input) };
  const at = now();
  const { token, hash } = generateToken();
  const expiresAt = new Date(at.getTime() + RESET_TTL_MS);
  const r = await insertPlatformAdminUser(db, {
    email: parsed.data.email,
    name: parsed.data.name,
    role: input.role ?? "super_admin",
    tokenHash: hash,
    tokenExpiresAt: expiresAt,
    now: at,
  });
  if (!r) return { created: false };
  const link = `${env.APP_URL.replace(/\/+$/, "")}/reset-password?token=${encodeURIComponent(token)}`;
  return { created: true, userId: r.userId, link, expiresAt };
}

/** Tenant metadata only: no member names, emails or business data. */
export type TenantMetadata = {
  id: string;
  name: string;
  slug: string | null;
  status: string;
  planCode: string | null;
  memberCount: number;
  createdAt: Date;
};

/** Callers (platform module) have already authorized and clamped `limit`/`offset`. */
export async function listTenantMetadata(
  db: Db,
  p: { limit: number; offset: number },
): Promise<{ rows: TenantMetadata[]; total: number }> {
  const [total, page] = await Promise.all([countTenants(db), listTenantPage(db, p.limit, p.offset)]);
  const stats = await tenantStats(
    db,
    page.map((r) => r.id),
  );
  return {
    total,
    rows: page.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      status: r.status,
      planCode: stats.get(r.id)?.planCode ?? null,
      memberCount: stats.get(r.id)?.memberCount ?? 0,
      createdAt: r.createdAt,
    })),
  };
}

/** Re-issues the password-set link; only for an active platform admin with no password yet. */
export async function reissuePlatformAdminToken(
  db: Db,
  email: string,
  now: () => Date = () => new Date(),
): Promise<{ reissued: true; link: string; expiresAt: Date } | { reissued: false }> {
  const parsed = emailSchema.safeParse(email);
  if (!parsed.success) return { reissued: false };
  const at = now();
  const { token, hash } = generateToken();
  const expiresAt = new Date(at.getTime() + RESET_TTL_MS);
  const ok = await reissueResetToken(db, parsed.data, { tokenHash: hash, expiresAt, now: at });
  if (!ok) return { reissued: false };
  const link = `${env.APP_URL.replace(/\/+$/, "")}/reset-password?token=${encodeURIComponent(token)}`;
  return { reissued: true, link, expiresAt };
}

/** TEST-ONLY hook: runs after the status UPDATE, before the audit insert. */
export type StatusChangeHooks = { afterUpdate?: () => void | Promise<void> };

/**
 * Atomically suspends/reactivates a tenant and writes the platform audit row in ONE transaction:
 * the tenant row is locked (FOR UPDATE), so concurrent callers serialize and `before` is accurate.
 * Only active -> suspended and suspended -> active are allowed (any other source state, e.g.
 * closed or pending, throws ConflictError('INVALID_TENANT_TRANSITION')). A no-op (already in the
 * target status) succeeds with no audit row. The context cache is invalidated AFTER commit.
 * Authorization is the caller's job (platform module).
 */
export async function changeTenantStatusAudited(
  db: Db,
  p: {
    tenantId: string;
    status: "active" | "suspended";
    actorUserId: string;
    ip: string;
    reason: string;
  },
  hooks: StatusChangeHooks = {},
): Promise<{ changed: boolean }> {
  const changed = await db.transaction(async (tx) => {
    const before = await lockTenantStatus(tx, p.tenantId);
    if (before === null) throw new NotFoundError("Tenant not found");
    if (before === p.status) return false;
    const allowed =
      (before === "active" && p.status === "suspended") ||
      (before === "suspended" && p.status === "active");
    if (!allowed) throw new ConflictError("INVALID_TENANT_TRANSITION", "Tenant status cannot be changed from here");
    await setTenantStatusTx(tx, p.tenantId, p.status);
    await hooks.afterUpdate?.();
    await recordPlatformAudit(tx, {
      actorUserId: p.actorUserId,
      action: p.status === "suspended" ? "tenant.suspended" : "tenant.reactivated",
      entityType: "tenant",
      entityId: p.tenantId,
      after: { reason: p.reason, before, after: p.status },
      ip: p.ip,
    });
    return true;
  });
  if (changed) invalidateTenantCache(p.tenantId, defaultContextCache);
  return { changed };
}
