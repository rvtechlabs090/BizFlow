import { ValidationError } from "@/lib/errors";
import type { Tx } from "../../db/client";
import { findRolesByIds } from "../repo/roleRepo";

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
