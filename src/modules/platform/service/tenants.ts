import { z } from "zod";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import {
  getTenantStatus,
  listTenantMetadata,
  recordPlatformAudit,
  updateTenantStatus,
  type Db,
  type TenantMetadata,
} from "@/modules/core";
import { PLATFORM_FORBIDDEN, type PlatformActor } from "./auth";

/** Metadata only. The type deliberately has no member/employee names, emails or business data. */
export type TenantSummary = TenantMetadata;

export const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 25;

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
  const page = clampInt(q.page, 1, Number.MAX_SAFE_INTEGER, 1);
  const pageSize = clampInt(q.pageSize, 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE);
  const offset = (page - 1) * pageSize;
  return listTenantMetadata(db, { limit: pageSize, offset: Number.isSafeInteger(offset) ? offset : 0 });
}

const reasonSchema = z.string().trim().min(3, "Enter a reason (3-500 characters)").max(500, "Reason is too long");
const statusSchema = z.enum(["active", "suspended"]);

/**
 * Suspends or reactivates a tenant (closing is out of scope). Only `super_admin` and `admin`;
 * `support` gets ForbiddenError(PLATFORM_FORBIDDEN). Idempotent: a no-op succeeds without an audit
 * row. Writes a platform audit row `tenant.suspended` / `tenant.reactivated` with
 * `{ reason, before, after }` (never business data). The tenant context cache is invalidated by
 * `updateTenantStatus`, so the tenant's very next request fails/recovers.
 *
 * Not atomic across the status read, update and audit (core exposes no transaction hook for the
 * global tables): a concurrent change between read and update can mislabel `before` in the audit
 * row; the status itself is always last-writer-wins.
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

  const before = await getTenantStatus(db, id.data);
  if (before === null) throw new NotFoundError("Tenant not found");
  if (before === st.data) return;

  await updateTenantStatus(db, id.data, st.data);
  await recordPlatformAudit(db, {
    actorUserId: actor.userId,
    action: st.data === "suspended" ? "tenant.suspended" : "tenant.reactivated",
    entityType: "tenant",
    entityId: id.data,
    after: { reason: why.data, before, after: st.data },
    ip: actor.ip,
  });
}
