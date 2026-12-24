import { ForbiddenError, ValidationError } from "@/lib/errors";
import type { Tx } from "../../db/client";
import { widestScope } from "../../authz/scope";
import type { RequestContext } from "../../tenancy/context";
import { listMembershipRoleIds } from "../repo/memberRepo";
import { findRolesByIds, listGrantsForRoles, type Grant } from "../repo/roleRepo";

export const OWNER_ROLE_KEY = "owner";

/**
 * Resolves `roleIds` against the CURRENT tenant (RLS hides other tenants' roles, so a foreign id is
 * simply "not found"). Throws ValidationError if any id is unknown; returns the de-duplicated roles.
 */
export async function requireTenantRoles(tx: Tx, roleIds: readonly string[]) {
  const ids = [...new Set(roleIds)];
  const found = await findRolesByIds(tx, ids);
  if (found.length !== ids.length) {
    throw new ValidationError({ roleIds: ["One or more roles do not exist"] });
  }
  return found;
}

export const isOwnerRole = (r: { key: string; isSystem: boolean }) =>
  r.key === OWNER_ROLE_KEY && r.isSystem;

/**
 * Privilege-escalation guard: every (code, scope) in `grants` must be covered by the caller's own
 * permissions (code held, and the caller's scope at least as wide). Owners hold everything.
 */
export function assertCanGrant(ctx: RequestContext, grants: readonly Grant[]): void {
  for (const g of grants) {
    const mine = ctx.permissions.get(g.code);
    if (!mine || widestScope(mine, g.scope) !== mine) {
      throw new ForbiddenError(
        "GRANT_EXCEEDS_OWN_PERMISSIONS",
        "You cannot grant permissions you do not hold",
      );
    }
  }
}

/** assertCanGrant over the union of the grants of the given (tenant) roles. */
export async function assertCanGrantRoles(tx: Tx, ctx: RequestContext, roleIds: string[]): Promise<void> {
  assertCanGrant(ctx, await listGrantsForRoles(tx, roleIds));
}

/** True when the caller's own membership currently holds the system Owner role. */
export async function callerIsOwner(tx: Tx, ctx: RequestContext, ownerRoleId: string | null): Promise<boolean> {
  if (!ownerRoleId) return false;
  return (await listMembershipRoleIds(tx, ctx.membershipId)).includes(ownerRoleId);
}
