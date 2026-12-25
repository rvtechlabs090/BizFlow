"use client";

import { useState } from "react";
import { LogOutIcon, MenuIcon } from "lucide-react";
import { logoutAction } from "@/app/_actions/session";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import type { Theme } from "@/lib/theme";
import { Sidebar, type SidebarItem } from "./Sidebar";
import { TenantSwitcher, type WorkspaceOption } from "./TenantSwitcher";
import { ThemeToggle } from "./ThemeToggle";

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]!.toUpperCase())
      .join("") || "?"
  );
}

export function Topbar({
  items,
  tenantName,
  userName,
  userEmail,
  workspaces,
  theme,
}: {
  items: SidebarItem[];
  tenantName: string;
  userName: string;
  userEmail: string;
  workspaces: WorkspaceOption[];
  theme: Theme;
}) {
  const [drawer, setDrawer] = useState(false);
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-background px-3 sm:px-4">
      <Sheet open={drawer} onOpenChange={setDrawer}>
        <SheetTrigger render={<Button variant="ghost" size="icon" className="md:hidden" aria-label="Open navigation" />}>
          <MenuIcon />
        </SheetTrigger>
        <SheetContent side="left" className="w-64 gap-0 p-0" showCloseButton>
          <SheetHeader className="sr-only">
            <SheetTitle>Navigation</SheetTitle>
            <SheetDescription>Main navigation</SheetDescription>
          </SheetHeader>
          <Sidebar items={items} tenantName={tenantName} onNavigate={() => setDrawer(false)} />
        </SheetContent>
      </Sheet>

      <TenantSwitcher workspaces={workspaces} />
      <div className="flex-1" />
      <ThemeToggle initial={theme} />
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label="Account menu" />}>
          <Avatar className="size-7">
            <AvatarFallback>{initials(userName)}</AvatarFallback>
          </Avatar>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="grid">
              <span className="truncate text-sm font-medium text-foreground">{userName}</span>
              <span className="truncate text-xs font-normal">{userEmail}</span>
            </DropdownMenuLabel>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <form action={logoutAction}>
            <DropdownMenuItem render={<button type="submit" className="w-full" />}>
              <LogOutIcon aria-hidden="true" />
              Sign out
            </DropdownMenuItem>
          </form>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}
