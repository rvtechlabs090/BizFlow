import type { Metadata } from "next";
import { EmptyState } from "@/components/feedback/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { assertPermission, listBranches } from "@/modules/core";
import { orForbidden } from "../../../_lib/forbidden";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";
import { BranchDialog } from "./BranchDialogs";

export const metadata: Metadata = { title: "Branches" };

export default async function BranchesPage() {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    assertPermission(ctx, "core.branch.manage");
    const branches = await listBranches(ctx);
    return (
      <section className="grid gap-4" aria-labelledby="branches-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="branches-heading" className="text-lg font-medium">
            Branches
          </h2>
          <BranchDialog />
        </div>
        {branches.length === 0 ? (
          <EmptyState title="No branches yet" description="Add your head office and any other locations." action={<BranchDialog />} />
        ) : (
          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <caption className="sr-only">Branches</caption>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Address</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {branches.map((b) => (
                  <TableRow key={b.id}>
                    <TableCell className="font-medium">{b.name}</TableCell>
                    <TableCell>{b.address ?? "Not set"}</TableCell>
                    <TableCell>{b.isHeadOffice ? <Badge>Head office</Badge> : <Badge variant="outline">Branch</Badge>}</TableCell>
                    <TableCell className="text-right">
                      <BranchDialog branch={{ id: b.id, name: b.name, address: b.address, isHeadOffice: b.isHeadOffice }} />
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
