import type { Metadata } from "next";
import { EmptyState } from "@/components/feedback/EmptyState";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { assertModule, assertPermission } from "@/modules/core";
import { currentLeaveDate, getEmployeeBalances, listEmployees } from "@/modules/hrm";
import { orForbidden } from "../../../_lib/forbidden";
import { firstParam } from "../../../_lib/form";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";
import { OpenYearCard } from "../_components/OpenYearCard";
import { AdjustDialog } from "../_components/AdjustDialog";
import { formatDays, isUuid } from "../_components/helpers";

export const metadata: Metadata = { title: "Leave balances" };

const control =
  "h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

export default async function BalancesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    assertModule(ctx, "hrm");
    const canManage = ctx.permissions.has("hrm.leave.manage");
    const canRead = ctx.permissions.has("hrm.leave.read");
    if (!canManage) assertPermission(ctx, "hrm.leave.read");
    const sp = await searchParams;
    const rawEmployee = firstParam(sp.employee);
    const employeeId = isUuid(rawEmployee) ? rawEmployee : undefined;
    const rawYear = Number(firstParam(sp.year));
    const year = Number.isInteger(rawYear) && rawYear >= 2000 && rawYear <= 2100 ? rawYear : undefined;
    const search = (firstParam(sp.q) ?? "").trim().slice(0, 100);
    const canList = ctx.permissions.has("hrm.employee.read");
    const people = canList ? (await listEmployees(ctx, { pageSize: 100, ...(search ? { search } : {}) })).rows : [];
    const balances = employeeId && canRead ? await getEmployeeBalances(ctx, employeeId, year) : [];
    const chosen = people.find((p) => p.id === employeeId);
    const shownYear = balances[0]?.year ?? year;
    const currentYear = canManage ? Number((await currentLeaveDate(ctx)).slice(0, 4)) : 0;
    const name = chosen?.fullName ?? "this employee";

    return (
      <section className="grid gap-4" aria-labelledby="balances-heading">
        <h1 id="balances-heading" className="text-2xl font-semibold tracking-tight">
          Leave balances
        </h1>
        <p className="text-sm text-muted-foreground">
          {canManage
            ? "Choose an employee to see their balances and adjust them. Every adjustment needs a note and is recorded in the audit log."
            : "Choose an employee to see their balances. Only HR can adjust them."}
        </p>
        {canManage && <OpenYearCard currentYear={currentYear} />}
        {!canRead && <p className="text-sm text-muted-foreground">You can adjust balances but need permission to read leave to view them.</p>}
        {people.length >= 100 && <p className="text-sm text-muted-foreground">Showing the first 100 employees. Search by name or number to find others.</p>}
        {!canList && <p className="text-sm text-muted-foreground">You need permission to read employees to pick someone from this page.</p>}
        <form method="get" className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor="balances-search">Find employee</Label>
            <input id="balances-search" name="q" defaultValue={search} placeholder="Name or number" maxLength={100} className={control} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="balances-employee">Employee</Label>
            <select id="balances-employee" name="employee" defaultValue={employeeId ?? ""} className={`${control} min-w-56`}>
              <option value="">Choose an employee</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.fullName} ({p.employeeNo})
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="balances-year">Year</Label>
            <input id="balances-year" name="year" type="number" min={2000} max={2100} defaultValue={shownYear} className={`${control} w-24`} />
          </div>
          <Button type="submit" variant="outline">
            Show
          </Button>
        </form>
        {!employeeId ? (
          <EmptyState title="Choose an employee" description="Search by name or number, pick the person and press Show." />
        ) : balances.length === 0 ? (
          <EmptyState title="No leave types" description="Set up leave types first." />
        ) : (
          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <caption className="sr-only">
                Leave balances for {name} in {shownYear}
              </caption>
              <TableHeader>
                <TableRow>
                  <TableHead>Leave type</TableHead>
                  <TableHead className="text-right">Entitled</TableHead>
                  <TableHead className="text-right">Carried</TableHead>
                  <TableHead className="text-right">Adjusted</TableHead>
                  <TableHead className="text-right">Taken</TableHead>
                  <TableHead className="text-right">Pending</TableHead>
                  <TableHead className="text-right">Available</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {balances.map((b) => (
                  <TableRow key={b.leaveTypeId}>
                    <TableCell className="font-medium">{b.leaveTypeName}</TableCell>
                    <TableCell className="text-right">{b.entitled}</TableCell>
                    <TableCell className="text-right">{b.carried}</TableCell>
                    <TableCell className="text-right">{b.adjusted}</TableCell>
                    <TableCell className="text-right">{b.taken}</TableCell>
                    <TableCell className="text-right">{b.pending}</TableCell>
                    <TableCell className="text-right">{b.paid && !b.allowNegative ? formatDays(b.available) : `${b.available} (no limit)`}</TableCell>
                    <TableCell className="text-right">
                      {canManage && <AdjustDialog employeeId={employeeId} employeeName={name} leaveTypeId={b.leaveTypeId} leaveTypeName={b.leaveTypeName} year={b.year} />}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    );
  });
}
