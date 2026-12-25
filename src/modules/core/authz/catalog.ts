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

const hrm = (
  code: string,
  supportsScope: boolean,
  description: string,
): PermissionDef & { moduleCode: "hrm" } => ({
  code,
  moduleCode: "hrm",
  supportsScope,
  description,
});

/** HRM permission definitions (data only; core never imports the hrm module) [Phase 2A]. */
export const hrmPermissions = Object.freeze([
  hrm("hrm.department.read", false, "View departments"),
  hrm("hrm.department.manage", false, "Create, edit and delete departments"),
  hrm("hrm.designation.read", false, "View designations"),
  hrm("hrm.designation.manage", false, "Create, edit and delete designations"),
  hrm("hrm.employee.read", true, "View employees"),
  hrm("hrm.employee.create", false, "Create employees"),
  hrm("hrm.employee.update", true, "Edit employees"),
  hrm("hrm.employee.sensitive.read", false, "View NIC, date of birth and bank details"),
  hrm("hrm.employee.import", false, "Import employees from CSV"),
  hrm("hrm.document.read", true, "View employee documents"),
  hrm("hrm.document.manage", true, "Upload and delete employee documents"),
  hrm("hrm.lifecycle.read", true, "View onboarding and exit cases"),
  hrm("hrm.lifecycle.manage", true, "Manage onboarding, resignation and termination"),
  hrm("hrm.leave.apply", false, "Apply for leave (own record)"),
  hrm("hrm.leave.read", true, "View leave requests and balances"),
  hrm("hrm.leave.approve", true, "Approve or reject leave requests"),
  hrm("hrm.leave.manage", true, "Apply on behalf, cancel any leave, adjust balances and open the leave year"),
  hrm("hrm.leave.type.manage", false, "Manage leave types, entitlement policies and leave settings"),
  hrm("hrm.holiday.read", false, "View the holiday calendar"),
  hrm("hrm.holiday.manage", false, "Manage the holiday calendar"),
  hrm("hrm.report.read", true, "View HR reports"),
].map((p) => Object.freeze(p))) satisfies readonly PermissionDef[];

/**
 * Every permission in the system. Later phases append their module catalog here
 * (e.g. `...hrmPermissions`); seeding and the Owner role template both derive from this list.
 */
export const allPermissions: readonly PermissionDef[] = Object.freeze([...corePermissions, ...hrmPermissions]);

export type PermissionGrant = { code: string; scope: Scope };
