import { CircleIcon, LayoutDashboardIcon, SettingsIcon, type LucideIcon } from "lucide-react";

/** Maps the string icon names of NavItem (core is UI-free) to lucide components. */
const ICONS: Record<string, LucideIcon> = {
  LayoutDashboard: LayoutDashboardIcon,
  Settings: SettingsIcon,
};

export function NavIcon({ name, className }: { name: string; className?: string }) {
  const Icon = ICONS[name] ?? CircleIcon;
  return <Icon className={className} aria-hidden="true" />;
}
