"use client";

import { useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { EMPLOYEE_STATUSES, humanize } from "./helpers";

type Opt = { value: string; label: string };
const sel =
  "h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

/** Department / designation / status / branch filters kept in the query string. */
export function EmployeeFilters({
  departments,
  designations,
  branches,
}: {
  departments: Opt[];
  designations: Opt[];
  branches: Opt[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();

  function set(key: string, value: string) {
    const sp = new URLSearchParams(params.toString());
    if (value) sp.set(key, value);
    else sp.delete(key);
    sp.delete("page");
    const qs = sp.toString();
    startTransition(() => router.push(qs ? `${pathname}?${qs}` : pathname));
  }

  const field = (key: string, label: string, all: string, options: Opt[]) => (
    <label className="grid gap-1 text-xs text-muted-foreground">
      {label}
      <select
        className={sel}
        value={params.get(key) ?? ""}
        onChange={(e) => set(key, e.target.value)}
        disabled={pending}
      >
        <option value="">{all}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );

  const active = ["department", "designation", "status", "branch"].some((k) => params.get(k));
  return (
    <div role="group" aria-label="Filter employees" className="flex flex-wrap items-end gap-3">
      {field("department", "Department", "All departments", departments)}
      {field("designation", "Designation", "All designations", designations)}
      {field(
        "status",
        "Status",
        "All statuses",
        EMPLOYEE_STATUSES.map((s) => ({ value: s, label: humanize(s) })),
      )}
      {branches.length > 0 && field("branch", "Branch", "All branches", branches)}
      {active && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            const sp = new URLSearchParams(params.toString());
            for (const k of ["department", "designation", "status", "branch", "page"]) sp.delete(k);
            const qs = sp.toString();
            startTransition(() => router.push(qs ? `${pathname}?${qs}` : pathname));
          }}
        >
          Clear filters
        </Button>
      )}
    </div>
  );
}
