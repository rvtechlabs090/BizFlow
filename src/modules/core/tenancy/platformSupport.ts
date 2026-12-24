import { z } from "zod";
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
