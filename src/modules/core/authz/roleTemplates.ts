import { allPermissions, type PermissionGrant } from "./catalog";

export type RoleTemplate = {
  key: string;
  name: string;
  description: string;
  isSystem: boolean;
  permissions: readonly PermissionGrant[];
};

const all = (...codes: string[]): PermissionGrant[] =>
  codes.map((code) => ({ code, scope: "all" as const }));

/**
 * Default role templates, copied per tenant at provisioning [05 §4, 03 §5.2].
 *
 * Phase 1 mapping (only `core.*` codes exist yet):
 * - owner: every permission in the catalog at scope `all` (computed, so new permissions reach
 *   NEW tenants automatically; backfilling existing tenants is a separate migration concern).
 * - business_admin: everything except `core.tenant.manage`.
 * - all other roles: `core.dashboard.read` only (that permission has no scope, so `all`).
 *   Each later phase appends its module's permission codes to the relevant templates below.
 */
const templates: RoleTemplate[] = [
  {
    key: "owner",
    name: "Owner",
    description: "Full access to the business",
    isSystem: true,
    permissions: all(...allPermissions.map((p) => p.code)),
  },
  {
    key: "business_admin",
    name: "Business Administrator",
    description: "Runs the business day to day",
    isSystem: false,
    permissions: all(
      ...allPermissions
        .map((p) => p.code)
        .filter((c) => c !== "core.tenant.manage"),
    ),
  },
  ...(
    [
      ["hr_manager", "HR Manager", "Leads the HR function"],
      ["hr_officer", "HR Officer", "Handles HR operations"],
      ["payroll_manager", "Payroll Manager", "Leads payroll"],
      ["payroll_officer", "Payroll Officer", "Handles payroll operations"],
      ["sales_manager", "Sales Manager", "Leads sales"],
      ["sales_rep", "Sales Representative", "Works leads and deals"],
      ["department_manager", "Department Manager", "Manages a department"],
      ["employee", "Employee", "Self-service access"],
      ["external_accountant", "External Accountant", "Read-only external access"],
    ] as const
  ).map(
    ([key, name, description]): RoleTemplate => ({
      key,
      name,
      description,
      isSystem: false,
      permissions: all("core.dashboard.read"),
    }),
  ),
];

// Frozen so callers cannot mutate the shared templates.
for (const t of templates) {
  for (const p of t.permissions) Object.freeze(p);
  Object.freeze(t.permissions);
  Object.freeze(t);
}
export const roleTemplates: readonly RoleTemplate[] = Object.freeze(templates);
