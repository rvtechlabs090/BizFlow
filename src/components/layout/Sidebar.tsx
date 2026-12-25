"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { NavIcon } from "./nav-icons";

export type SidebarItem = { key: string; label: string; href: string; icon: string };

/** Navigation list. Used inline on desktop and inside the mobile drawer (`onNavigate` closes it). */
export function Sidebar({
  items,
  tenantName,
  onNavigate,
}: {
  items: SidebarItem[];
  tenantName: string;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  return (
    <div className="flex h-full flex-col gap-4 bg-sidebar p-3 text-sidebar-foreground">
      <div className="px-2 pt-1">
        <p className="text-lg font-semibold text-sidebar-primary">BizOS</p>
        <p className="truncate text-xs text-muted-foreground" title={tenantName}>
          {tenantName}
        </p>
      </div>
      <nav aria-label="Main">
        <ul className="grid gap-1">
          {items.map((item) => {
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <li key={item.key}>
                <Link
                  href={item.href}
                  onClick={onNavigate}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex items-center gap-2 rounded-lg px-2.5 py-2 text-sm font-medium outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-ring/50",
                    active && "bg-sidebar-accent text-sidebar-accent-foreground",
                  )}
                >
                  <NavIcon name={item.icon} className="size-4" />
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
