import type { Metadata } from "next";
import { EmptyState } from "@/components/feedback/EmptyState";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { assertModule, assertPermission, listBranches } from "@/modules/core";
import { listDepartmentHeadOptions, listDepartments } from "@/modules/hrm";
import { orForbidden } from "../../_lib/forbidden";
import { getCtxOrRedirect } from "../../_lib/getCtxOrRedirect";
import { DeleteDepartmentButton, DepartmentDialog, type DepartmentOptions } from "./DepartmentDialogs";

export const metadata: Metadata = { title: "Departments" };

export default async function DepartmentsPage() {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    assertModule(ctx, "hrm");
    assertPermission(ctx, "hrm.department.read");
    const canManage = ctx.permissions.has("hrm.department.manage");
    const departments = await listDepartments(ctx);
    // Branch names need core.dashboard.read; callers without it see no name rather than a placeholder.
    const branchList = ctx.permissions.has("core.dashboard.read") ? await listBranches(ctx) : [];
    const options: DepartmentOptions | null = canManage
      ? {
          departments: departments.map((d) => ({ id: d.id, name: d.name })),
          heads: (await listDepartmentHeadOptions(ctx)).map((h) => ({ id: h.id, label: `${h.fullName} (${h.employeeNo})` })),
          branches: branchList.map((b) => ({ id: b.id, name: b.name })),
        }
      : null;
    const nameOf = new Map(departments.map((d) => [d.id, d.name]));
    const branchName = new Map(branchList.map((b) => [b.id, b.name]));
    return (
      <section className="grid gap-4" aria-labelledby="departments-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 id="departments-heading" className="text-2xl font-semibold tracking-tight">
            Departments
          </h1>
          {options && <DepartmentDialog options={options} />}
        </div>
        {departments.length === 0 ? (
          <EmptyState
            title="No departments yet"
            description="Departments group your employees and decide what a department manager can see."
            action={options ? <DepartmentDialog options={options} /> : undefined}
          />
        ) : (
          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <caption className="sr-only">Departments</caption>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Code</TableHead>
                  <TableHead>Parent</TableHead>
                  <TableHead>Head</TableHead>
                  <TableHead>Branch</TableHead>
                  <TableHead className="text-right">Employees</TableHead>
                  {options && (
                    <TableHead>
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {departments.map((d) => (
                  <TableRow key={d.id}>
                    <TableCell className="font-medium">{d.name}</TableCell>
                    <TableCell>{d.code ?? "Not set"}</TableCell>
                    <TableCell>{d.parentId ? (nameOf.get(d.parentId) ?? "Unknown") : "None"}</TableCell>
                    <TableCell>{d.headName ?? "None"}</TableCell>
                    <TableCell>{d.branchId ? (branchName.get(d.branchId) ?? "—") : "Any"}</TableCell>
                    <TableCell className="text-right">{d.employeeCount}</TableCell>
                    {options && (
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-2">
                          <DepartmentDialog
                            options={options}
                            department={{ id: d.id, name: d.name, code: d.code, parentId: d.parentId, headEmployeeId: d.headEmployeeId, branchId: d.branchId }}
                          />
                          <DeleteDepartmentButton id={d.id} name={d.name} />
                        </div>
                      </TableCell>
                    )}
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
