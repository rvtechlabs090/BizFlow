"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";
import { toast } from "sonner";
import { switchWorkspace } from "@/app/_actions/session";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type WorkspaceOption = { tenantId: string; tenantName: string; active: boolean };

/** Lists the user's workspaces; selecting one calls the server action that uses core `setActiveTenant`. */
export function TenantSwitcher({ workspaces }: { workspaces: WorkspaceOption[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const active = workspaces.find((w) => w.active);

  function select(tenantId: string) {
    setOpen(false);
    startTransition(async () => {
      const r = await switchWorkspace(tenantId);
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      router.push("/dashboard");
      router.refresh();
    });
  }

  if (workspaces.length <= 1) {
    return <span className="truncate text-sm font-medium">{active?.tenantName}</span>;
  }
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        render={<Button variant="outline" disabled={pending} aria-label="Switch workspace" className="max-w-56" />}
      >
        <span className="truncate">{active?.tenantName ?? "Choose workspace"}</span>
        <ChevronsUpDownIcon className="size-3.5 opacity-60" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
          {workspaces.map((w) => (
            <DropdownMenuItem key={w.tenantId} onClick={() => !w.active && select(w.tenantId)}>
              <span className="flex-1 truncate">{w.tenantName}</span>
              {w.active && <CheckIcon className="size-4" aria-label="Current workspace" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
