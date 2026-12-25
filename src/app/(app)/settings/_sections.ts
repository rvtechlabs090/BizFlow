/**
 * Settings sections with the permission that opens each (the same codes the core services check).
 * Navigation and the landing page only list what the caller can open; each page still enforces it.
 */
export type SettingsSection = {
  key: string;
  label: string;
  href: string;
  description: string;
  /** user needs ANY of these */
  anyOf: readonly string[];
};

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { key: "business", label: "Business", href: "/settings/business", description: "Business profile, tax and registration details.", anyOf: ["core.tenant.read", "core.tenant.manage"] },
  { key: "users", label: "Users", href: "/settings/users", description: "Invite people and manage their roles and access.", anyOf: ["core.user.read"] },
  { key: "roles", label: "Roles", href: "/settings/roles", description: "Create roles and choose what each can do.", anyOf: ["core.role.manage"] },
  { key: "modules", label: "Modules", href: "/settings/modules", description: "Turn product modules on or off for your business.", anyOf: ["core.module.manage"] },
  { key: "branches", label: "Branches", href: "/settings/branches", description: "Manage your head office and branches.", anyOf: ["core.branch.manage"] },
  { key: "audit", label: "Audit log", href: "/settings/audit", description: "Review who changed what and when.", anyOf: ["core.audit.read"] },
];

export function visibleSections(permissions: ReadonlyMap<string, unknown>): SettingsSection[] {
  return SETTINGS_SECTIONS.filter((s) => s.anyOf.some((c) => permissions.has(c)));
}
