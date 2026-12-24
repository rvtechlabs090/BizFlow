import { z } from "zod";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import {
  changeTenantStatusAudited,
  listTenantMetadata,
  type Db,
  type TenantMetadata,
} from "@/modules/core";
import { PLATFORM_FORBIDDEN, type PlatformActor } from "./auth";

/** Metadata only. The type deliberately has no member/employee names, emails or business data. */
export type TenantSummary = TenantMetadata;

export const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 25;
/** Offsets beyond this just return an empty page (and stay within int8). */
const MAX_OFFSET = 1_000_000_000;

const ROLES = new Set(["super_admin", "admin", "support"]);
const MUTATING_ROLES = new Set(["super_admin", "admin"]);

function assertKnownRole(actor: PlatformActor): void {
  if (!actor || !ROLES.has(actor.platformRole)) {
    throw new ForbiddenError(PLATFORM_FORBIDDEN, "Platform access denied");
  }
}

const clampInt = (n: number, min: number, max: number, fallback: number): number =>
  Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : fallback;

/** Any platform role may list. `page >= 1`, `1 <= pageSize <= 100`; newest first, stable by id. */
export async function listTenants(
  db: Db,
  actor: PlatformActor,
  q: { page: number; pageSize: number },
): Promise<{ rows: TenantSummary[]; total: number }> {
  assertKnownRole(actor);
  const page = clampInt(q.page, 1, MAX_OFFSET, 1);
  const pageSize = clampInt(q.pageSize, 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE);
  const offset = (page - 1) * pageSize;
  return listTenantMetadata(db, { limit: pageSize, offset: Math.min(offset, MAX_OFFSET) });
}

const reasonSchema = z.string().trim().min(3, "Enter a reason (3-500 characters)").max(500, "Reason is too long");
const statusSchema = z.enum(["active", "suspended"]);

/**
 * Suspends or reactivates a tenant (closing is out of scope). Only `super_admin` and `admin`;
 * `support` gets ForbiddenError(PLATFORM_FORBIDDEN). Idempotent: a no-op succeeds without an audit
 * row. Writes a platform audit row `tenant.suspended` / `tenant.reactivated` with
 * `{ reason, before, after }` (never business data). The tenant context cache is invalidated by
 * core `changeTenantStatusAudited` after commit, so the tenant's very next request fails/recovers.
 * The lock, status change and audit row are one transaction (accurate `before`, no audit without a
 * change and no change without audit). Only active<->suspended; other states throw
 * ConflictError('INVALID_TENANT_TRANSITION').
 */
export async function setTenantStatus(
  db: Db,
  actor: PlatformActor,
  tenantId: string,
  status: "active" | "suspended",
  reason: string,
): Promise<void> {
  assertKnownRole(actor);
  if (!MUTATING_ROLES.has(actor.platformRole)) {
    throw new ForbiddenError(PLATFORM_FORBIDDEN, "Platform access denied");
  }
  const st = statusSchema.safeParse(status);
  if (!st.success) throw new ValidationError({ status: ["Status must be active or suspended"] });
  const why = reasonSchema.safeParse(reason);
  if (!why.success) throw new ValidationError({ reason: [why.error.issues[0]!.message] });
  const id = z.uuid().safeParse(tenantId);
  if (!id.success) throw new NotFoundError("Tenant not found");

  await changeTenantStatusAudited(db, {
    tenantId: id.data,
    status: st.data,
    actorUserId: actor.userId,
    ip: actor.ip,
    reason: why.data,
  });
}
