import { NotFoundError } from "@/lib/errors";
import { recordAudit } from "../../audit/audit";
import { getAppDb, type Db } from "../../db/client";
import { assertPermission } from "../../authz/assert";
import type { RequestContext } from "../../tenancy/context";
import { withTenant } from "../../tenancy/withTenant";
import {
  findProfile,
  updateProfileRow,
  updateTenantRow,
  type ProfileRow,
} from "../repo/settingsRepo";
import {
  parseOrThrow,
  tenantProfilePatchSchema,
  type TenantProfilePatch,
} from "../validation/settingsSchemas";

export type TenantProfile = ProfileRow;

const TENANT_KEYS = ["name", "country", "currency", "timezone"] as const;

/** Needs `core.tenant.read`. Merges the global tenant row (name = trading name, country, currency, timezone) with the profile. */
export async function getTenantProfile(
  ctx: RequestContext,
  db: Db = getAppDb(),
): Promise<TenantProfile> {
  assertPermission(ctx, "core.tenant.read");
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const p = await findProfile(tx, ctx.tenantId);
      if (!p) throw new NotFoundError("Business profile not found");
      return p;
    },
    db,
  );
}

/**
 * Needs `core.tenant.manage`. Strict partial update (unknown keys rejected). `name` is the trading
 * name and is stored as `tenants.name` (the display name used across the app, so it stays in sync by
 * construction); the rest of the profile lives in `tenant_profiles`. Audit: `tenant.profile_updated`
 * with before/after of the changed fields only.
 */
export async function updateTenantProfile(
  ctx: RequestContext,
  input: unknown,
  db: Db = getAppDb(),
): Promise<TenantProfile> {
  assertPermission(ctx, "core.tenant.manage");
  const patch: TenantProfilePatch = parseOrThrow(
    tenantProfilePatchSchema,
    input,
  );
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const before = await findProfile(tx, ctx.tenantId);
      if (!before) throw new NotFoundError("Business profile not found");
      const tenantPatch: Record<string, string> = {};
      const profilePatch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch)) {
        if ((TENANT_KEYS as readonly string[]).includes(k))
          tenantPatch[k] = v as string;
        else profilePatch[k] = v;
      }
      if (Object.keys(tenantPatch).length)
        await updateTenantRow(tx, ctx.tenantId, tenantPatch);
      // Always touch the profile row so updated_at moves on every successful update.
      await updateProfileRow(tx, ctx.tenantId, profilePatch);
      const after = (await findProfile(tx, ctx.tenantId))!;
      const keys = Object.keys(patch) as (keyof ProfileRow)[];
      await recordAudit(tx, ctx, {
        action: "tenant.profile_updated",
        entityType: "tenant",
        entityId: ctx.tenantId,
        before: Object.fromEntries(keys.map((k) => [k, before[k]])),
        after: Object.fromEntries(keys.map((k) => [k, after[k]])),
      });
      return after;
    },
    db,
  );
}
