import type { RequestContext } from "./context";

/** `icon` is a lucide icon name the UI maps to a component (kept a string so this stays UI-free). */
export type NavItem = { key: string; label: string; href: string; icon: string };

type NavDef = NavItem & {
  /** Module that must be enabled for the item to appear. */
  module: string;
  /** Item shows when the user holds at least one of these permissions. */
  anyOf: readonly string[];
};

/** Settings entry points: any of these opens the Settings area (each page still checks its own code). */
const SETTINGS_PERMISSIONS = [
  "core.tenant.read",
  "core.tenant.manage",
  "core.user.read",
  "core.user.invite",
  "core.user.manage",
  "core.role.manage",
  "core.module.manage",
  "core.branch.manage",
  "core.audit.read",
] as const;

/** Later phases append their module entries here (disabled-by-gate: module AND permission). */
const NAV: readonly NavDef[] = [
  {
    key: "dashboard",
    label: "Dashboard",
    href: "/dashboard",
    icon: "LayoutDashboard",
    module: "core",
    anyOf: ["core.dashboard.read"],
  },
  {
    key: "settings",
    label: "Settings",
    href: "/settings",
    icon: "Settings",
    module: "core",
    anyOf: SETTINGS_PERMISSIONS,
  },
  {
    key: "employees",
    label: "Employees",
    href: "/employees",
    icon: "Users",
    module: "hrm",
    anyOf: ["hrm.employee.read"],
  },
  {
    key: "departments",
    label: "Departments",
    href: "/departments",
    icon: "Network",
    module: "hrm",
    anyOf: ["hrm.department.read"],
  },
  {
    key: "designations",
    label: "Designations",
    href: "/designations",
    icon: "BadgeCheck",
    module: "hrm",
    anyOf: ["hrm.designation.read"],
  },
  {
    key: "leave",
    label: "Leave",
    href: "/leave",
    icon: "CalendarDays",
    module: "hrm",
    anyOf: ["hrm.leave.apply", "hrm.leave.read", "hrm.leave.approve", "hrm.leave.manage", "hrm.leave.type.manage"],
  },
  {
    key: "holidays",
    label: "Holidays",
    href: "/holidays",
    icon: "PartyPopper",
    module: "hrm",
    anyOf: ["hrm.holiday.read", "hrm.holiday.manage"],
  },
  {
    key: "hr-reports",
    label: "HR reports",
    href: "/reports/hr",
    icon: "ChartColumn",
    module: "hrm",
    anyOf: ["hrm.report.read"],
  },
];

/**
 * Navigation for the app shell: an item is shown only when its module is enabled for the tenant AND
 * the user holds one of its permissions. Navigation is a convenience; pages and services enforce
 * permissions themselves.
 */
export function buildNavigation(ctx: RequestContext, enabledModules: string[]): NavItem[] {
  const enabled = new Set(enabledModules);
  return NAV.filter(
    (d) => enabled.has(d.module) && d.anyOf.some((code) => ctx.permissions.has(code)),
  ).map(({ key, label, href, icon }) => ({ key, label, href, icon }));
}
