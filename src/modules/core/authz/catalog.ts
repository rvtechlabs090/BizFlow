import type { Scope } from "../tenancy/context";

export type PermissionDef = {
  code: string;
  moduleCode: string;
  supportsScope: boolean;
  description: string;
};

const core = (
  code: string,
  supportsScope: boolean,
  description: string,
): PermissionDef & { moduleCode: "core" } => ({
  code,
  moduleCode: "core",
  supportsScope,
  description,
});

/** Phase 1 permission catalog. Codes are `<module>.<resource>.<action>` [05 §3.1]. */
export const corePermissions = Object.freeze([
  core("core.tenant.read", false, "View business settings and profile"),
  core("core.tenant.manage", false, "Manage business settings and profile"),
  core("core.module.manage", false, "Enable and disable modules"),
  core("core.user.read", true, "View users and memberships"),
  core("core.user.invite", false, "Invite users"),
  core("core.user.manage", false, "Edit, disable and remove users"),
  // TODO: add a read-only `core.role.read` so role pickers do not need manage/invite/user.manage;
  // until then listRoles accepts any of those three (see users/service/roles.ts).
  core("core.role.manage", false, "Create and edit roles and their permissions"),
  core("core.branch.manage", false, "Manage branches"),
  core("core.audit.read", true, "View the audit log"),
  core("core.dashboard.read", false, "View the dashboard"),
].map((p) => Object.freeze(p))) satisfies readonly PermissionDef[];

/**
 * Every permission in the system. Later phases append their module catalog here
 * (e.g. `...hrmPermissions`); seeding and the Owner role template both derive from this list.
 */
export const allPermissions: readonly PermissionDef[] = Object.freeze([...corePermissions]);

export type PermissionGrant = { code: string; scope: Scope };
