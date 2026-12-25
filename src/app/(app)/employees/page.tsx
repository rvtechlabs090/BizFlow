import type { Metadata } from "next";
import Link from "next/link";
import { PlusIcon } from "lucide-react";
import { DataTable, type DataTableRow } from "@/components/data-table/DataTable";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { assertModule, assertPermission } from "@/modules/core";
import { listEmployees } from "@/modules/hrm";
import { orForbidden } from "../../_lib/forbidden";
import { getCtxOrRedirect } from "../../_lib/getCtxOrRedirect";
import { EmployeeFilters } from "./_components/EmployeeFilters";
import { formatIsoDate, humanize, parseEmployeeQuery } from "./_components/helpers";
import { loadPickers } from "./_components/lookups";

export const metadata: Metadata = { title: "Employees" };

export default async function EmployeesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    assertModule(ctx, "hrm");
    assertPermission(ctx, "hrm.employee.read");
    const q = parseEmployeeQuery(await searchParams);
    const [{ rows, total }, pickers] = await Promise.all([listEmployees(ctx, q), loadPickers(ctx)]);
    const canCreate = ctx.permissions.has("hrm.employee.create");

    const tableRows: DataTableRow[] = rows.map((e) => ({
      id: e.id,
      cells: {
        employeeNo: e.employeeNo,
        name: (
          <Link href={`/employees/${e.id}`} className="font-medium underline-offset-4 hover:underline">
            {e.fullName}
          </Link>
        ),
        department: e.departmentName ?? "None",
        designation: e.designationTitle ?? "None",
        status: (
          <Badge variant={e.status === "active" ? "default" : e.status === "on_notice" ? "secondary" : "outline"}>
            {humanize(e.status)}
          </Badge>
        ),
        joined: formatIsoDate(e.joinedOn),
      },
    }));

    const filtered = !!(q.departmentId || q.designationId || q.branchId || q.status);
    const addButton = canCreate ? (
      <Link href="/employees/new" className={buttonVariants()}>
        <PlusIcon aria-hidden="true" data-icon="inline-start" />
        Add employee
      </Link>
    ) : undefined;
    const importButton = ctx.permissions.has("hrm.employee.import") && ctx.permissions.has("hrm.employee.create") ? (
      <Link href="/employees/import" className={buttonVariants({ variant: "outline" })}>
        Import CSV
      </Link>
    ) : undefined;

    return (
      <section className="grid gap-4" aria-labelledby="employees-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 id="employees-heading" className="text-2xl font-semibold tracking-tight">
            Employees
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            {importButton}
            {addButton}
          </div>
        </div>
        <EmployeeFilters
          departments={pickers.departments.map((d) => ({ value: d.id, label: d.name }))}
          designations={pickers.designations.map((d) => ({ value: d.id, label: d.title }))}
          branches={pickers.branches.map((b) => ({ value: b.id, label: b.name }))}
        />
        <DataTable
          caption="Employees"
          searchPlaceholder="Search by name, number, email or phone"
          columns={[
            { key: "employeeNo", header: "Number" },
            { key: "name", header: "Name" },
            { key: "department", header: "Department" },
            { key: "designation", header: "Designation" },
            { key: "status", header: "Status" },
            { key: "joined", header: "Joined" },
          ]}
          rows={tableRows}
          total={total}
          page={q.page}
          pageSize={q.pageSize}
          query={q.search ?? ""}
          emptyTitle={filtered ? "No employees match your filters" : "No employees yet"}
          emptyDescription={
            filtered ? "Try different filters." : "Add your first employee to start building your people records."
          }
          keepEmptyActionOnSearch={filtered}
          emptyAction={
            filtered ? (
              <Link href="/employees" className={buttonVariants({ variant: "outline" })}>
                Clear filters
              </Link>
            ) : (
              addButton
            )
          }
        />
      </section>
    );
  });
}
