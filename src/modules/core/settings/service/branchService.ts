import { ConflictError, NotFoundError } from "@/lib/errors";
import { recordAudit } from "../../audit/audit";
import { getAppDb, type Db } from "../../db/client";
import { assertPermission } from "../../authz/assert";
import type { RequestContext } from "../../tenancy/context";
import { withTenant } from "../../tenancy/withTenant";
import {
  branchNameTaken,
  clearHeadOffice,
  countBranches,
  findBranch,
  findCurrentPlan,
  insertBranch,
  listBranchRows,
  lockTenantScope,
  updateBranchRow,
  type BranchRow,
} from "../repo/settingsRepo";
import {
  branchCreateSchema,
  branchPatchSchema,
  parseOrThrow,
} from "../validation/settingsSchemas";

export type Branch = Pick<
  BranchRow,
  "id" | "name" | "address" | "isHeadOffice" | "createdAt" | "updatedAt"
>;

const view = (b: BranchRow): Branch => ({
  id: b.id,
  name: b.name,
  address: b.address,
  isHeadOffice: b.isHeadOffice,
  createdAt: b.createdAt,
  updatedAt: b.updatedAt,
});
const audited = (b: BranchRow) => ({
  name: b.name,
  address: b.address,
  isHeadOffice: b.isHeadOffice,
});

/** Needs `core.dashboard.read` (every role template holds it; branch lists feed pickers app-wide). Head office first. */
export async function listBranches(
  ctx: RequestContext,
  db: Db = getAppDb(),
): Promise<Branch[]> {
  assertPermission(ctx, "core.dashboard.read");
  return withTenant(
    ctx.tenantId,
    async (tx) => (await listBranchRows(tx)).map(view),
    db,
  );
}

/**
 * Needs `core.branch.manage`. Name unique per tenant case-insensitively (BRANCH_NAME_TAKEN); plan
 * `max_branches` enforced (PLAN_LIMIT; null = unlimited). The schema has no branch status, so every
 * branch counts toward the limit. `isHeadOffice: true` unsets the previous head office (same tx).
 * Writers are serialized per tenant (advisory lock) so limit and name checks are race-free.
 */
export async function createBranch(
  ctx: RequestContext,
  input: unknown,
  db: Db = getAppDb(),
): Promise<Branch> {
  assertPermission(ctx, "core.branch.manage");
  const data = parseOrThrow(branchCreateSchema, input);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, "branches", ctx.tenantId);
      if (await branchNameTaken(tx, data.name)) {
        throw new ConflictError(
          "BRANCH_NAME_TAKEN",
          "A branch with this name already exists",
        );
      }
      const plan = await findCurrentPlan(tx);
      if (
        plan?.maxBranches != null &&
        (await countBranches(tx)) >= plan.maxBranches
      ) {
        throw new ConflictError(
          "PLAN_LIMIT",
          "Your plan's branch limit has been reached",
        );
      }
      if (data.isHeadOffice) await clearHeadOffice(tx);
      const row = await insertBranch(tx, {
        tenantId: ctx.tenantId,
        name: data.name,
        address: data.address ?? null,
        isHeadOffice: data.isHeadOffice ?? false,
      });
      await recordAudit(tx, ctx, {
        action: "branch.created",
        entityType: "branch",
        entityId: row.id,
        after: audited(row),
      });
      return view(row);
    },
    db,
  );
}

/** Needs `core.branch.manage`. Another tenant's (or unknown) id -> NotFoundError. */
export async function updateBranch(
  ctx: RequestContext,
  branchId: string,
  input: unknown,
  db: Db = getAppDb(),
): Promise<Branch> {
  assertPermission(ctx, "core.branch.manage");
  const patch = parseOrThrow(branchPatchSchema, input);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, "branches", ctx.tenantId);
      const before = await findBranch(tx, branchId); // RLS hides other tenants' rows
      if (!before) throw new NotFoundError("Branch not found");
      if (
        patch.name !== undefined &&
        (await branchNameTaken(tx, patch.name, branchId))
      ) {
        throw new ConflictError(
          "BRANCH_NAME_TAKEN",
          "A branch with this name already exists",
        );
      }
      if (patch.isHeadOffice) await clearHeadOffice(tx, branchId);
      const row = await updateBranchRow(tx, branchId, patch);
      await recordAudit(tx, ctx, {
        action: "branch.updated",
        entityType: "branch",
        entityId: branchId,
        before: audited(before),
        after: audited(row),
      });
      return view(row);
    },
    db,
  );
}
