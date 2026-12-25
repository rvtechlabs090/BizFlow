import type { Metadata } from "next";
import { EmptyState } from "@/components/feedback/EmptyState";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { assertModule, assertPermission } from "@/modules/core";
import { listDesignations } from "@/modules/hrm";
import { orForbidden } from "../../_lib/forbidden";
import { getCtxOrRedirect } from "../../_lib/getCtxOrRedirect";
import { DeleteDesignationButton, DesignationDialog } from "./DesignationDialogs";

export const metadata: Metadata = { title: "Designations" };

export default async function DesignationsPage() {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    assertModule(ctx, "hrm");
    assertPermission(ctx, "hrm.designation.read");
    const canManage = ctx.permissions.has("hrm.designation.manage");
    const designations = await listDesignations(ctx);
    const options = designations.map((d) => ({ id: d.id, title: d.title }));
    const titleOf = new Map(options.map((o) => [o.id, o.title]));
    return (
      <section className="grid gap-4" aria-labelledby="designations-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 id="designations-heading" className="text-2xl font-semibold tracking-tight">
            Designations
          </h1>
          {canManage && <DesignationDialog options={options} />}
        </div>
        {designations.length === 0 ? (
          <EmptyState
            title="No designations yet"
            description="Add the job titles used in your business."
            action={canManage ? <DesignationDialog options={options} /> : undefined}
          />
        ) : (
          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <caption className="sr-only">Designations</caption>
              <TableHeader>
                <TableRow>
                  <TableHead>Title</TableHead>
                  <TableHead>Level</TableHead>
                  <TableHead>Reports to</TableHead>
                  <TableHead className="text-right">Employees</TableHead>
                  {canManage && (
                    <TableHead>
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {designations.map((d) => (
                  <TableRow key={d.id}>
                    <TableCell className="font-medium">{d.title}</TableCell>
                    <TableCell>{d.level ?? "Not set"}</TableCell>
                    <TableCell>{d.reportsToDesignationId ? (titleOf.get(d.reportsToDesignationId) ?? "Unknown") : "Nobody"}</TableCell>
                    <TableCell className="text-right">{d.employeeCount}</TableCell>
                    {canManage && (
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-2">
                          <DesignationDialog
                            options={options}
                            designation={{ id: d.id, title: d.title, level: d.level, reportsToDesignationId: d.reportsToDesignationId }}
                          />
                          <DeleteDesignationButton id={d.id} title={d.title} />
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
