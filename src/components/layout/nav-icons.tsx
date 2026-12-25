import {
  BadgeCheckIcon,
  CircleIcon,
  LayoutDashboardIcon,
  NetworkIcon,
  SettingsIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";

/** Maps the string icon names of NavItem (core is UI-free) to lucide components. */
const ICONS: Record<string, LucideIcon> = {
  LayoutDashboard: LayoutDashboardIcon,
  Settings: SettingsIcon,
  Users: UsersIcon,
  Network: NetworkIcon,
  BadgeCheck: BadgeCheckIcon,
};

export function NavIcon({ name, className }: { name: string; className?: string }) {
  const Icon = ICONS[name] ?? CircleIcon;
  return <Icon className={className} aria-hidden="true" />;
}
