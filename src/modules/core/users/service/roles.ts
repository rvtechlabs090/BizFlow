import { randomBytes } from "node:crypto";
import { z } from "zod";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { getAppDb, type Db } from "../../db/client";
import { recordAudit } from "../../audit/audit";
import { assertPermission } from "../../authz/assert";
import type { RequestContext } from "../../tenancy/context";
import { invalidateTenantCache } from "../../tenancy/contextCache";
import { withTenant } from "../../tenancy/withTenant";
import { advisoryLock } from "../repo/lockRepo";
import {
  findRole,
  insertRole,
  listRoleGrants,
  listRolesWithGrants,
  replaceRoleGrants,
  roleNameExists,
  type Grant,
} from "../repo/roleRepo";
import { createRoleSchema, grantsSchema, parseOrThrow, validateGrants } from "../validation/schemas";
import { assertCanGrant, isOwnerRole } from "./shared";

export type RoleView = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  permissions: Grant[];
};

/**
 * Lists the tenant's roles with their grants. Catalog has no `core.role.read`, so any of
 * `core.role.manage`, `core.user.invite` or `core.user.manage` may list (inviters and member
 * managers need the role picker).
 */
export async function listRoles(ctx: RequestContext, db: Db = getAppDb()): Promise<RoleView[]> {
  const allowed = ["core.role.manage", "core.user.invite", "core.user.manage"].some((c) =>
    ctx.permissions.has(c),
  );
  if (!allowed) assertPermission(ctx, "core.role.manage"); // throws PERMISSION_DENIED
  return withTenant(ctx.tenantId, (tx) => listRolesWithGrants(tx), db);
}

const slug = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "role";

/** Creates a custom role (needs `core.role.manage`). Name unique per tenant, case-insensitively. */
export async function createRole(
  ctx: RequestContext,
  input: { name: string; permissions: Grant[] },
  db: Db = getAppDb(),
): Promise<{ id: string }> {
  assertPermission(ctx, "core.role.manage");
  const data = parseOrThrow(createRoleSchema, input);
  validateGrants(data.permissions);
  assertCanGrant(ctx, data.permissions);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await advisoryLock(tx, `roles:${ctx.tenantId}`);
      if (await roleNameExists(tx, data.name)) {
        throw new ConflictError("ROLE_NAME_TAKEN", "A role with this name already exists");
      }
      const id = await insertRole(tx, {
        tenantId: ctx.tenantId,
        key: `custom_${slug(data.name)}_${randomBytes(3).toString("hex")}`,
        name: data.name,
      });
      await replaceRoleGrants(tx, ctx.tenantId, id, data.permissions);
      await recordAudit(tx, ctx, {
        action: "role.created",
        entityType: "role",
        entityId: id,
        after: { name: data.name, permissions: data.permissions },
      });
      return { id };
    },
    db,
  );
}

/**
 * Replaces a role's permission set in one transaction (needs `core.role.manage`). Only the system
 * Owner role is immutable (ForbiddenError ROLE_IMMUTABLE); other templates are per-tenant copies
 * and editable. Busts the tenant's context cache so members see the change on the next request.
 */
export async function updateRolePermissions(
  ctx: RequestContext,
  roleId: string,
  permissions: Grant[],
  db: Db = getAppDb(),
): Promise<void> {
  assertPermission(ctx, "core.role.manage");
  const grants = parseOrThrow(z.strictObject({ permissions: grantsSchema }), { permissions }).permissions;
  validateGrants(grants);
  assertCanGrant(ctx, grants);
  await withTenant(
    ctx.tenantId,
    async (tx) => {
      const id = z.uuid().safeParse(roleId);
      const role = id.success ? await findRole(tx, id.data) : null;
      if (!role) throw new NotFoundError("Role not found");
      if (isOwnerRole(role)) throw new ForbiddenError("ROLE_IMMUTABLE", "The Owner role cannot be changed");
      const before = await listRoleGrants(tx, role.id);
      await replaceRoleGrants(tx, ctx.tenantId, role.id, grants);
      await recordAudit(tx, ctx, {
        action: "role.permissions_updated",
        entityType: "role",
        entityId: role.id,
        before: { permissions: before },
        after: { permissions: grants },
      });
    },
    db,
  );
  invalidateTenantCache(ctx.tenantId);
}
