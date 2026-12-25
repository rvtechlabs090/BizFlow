import type { Metadata } from "next";
import { assertModule, assertPermission } from "@/modules/core";
import { orForbidden } from "../../../_lib/forbidden";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";
import { ImportForm } from "./ImportForm";

export const metadata: Metadata = { title: "Import employees" };

export default async function ImportEmployeesPage() {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    assertModule(ctx, "hrm");
    assertPermission(ctx, "hrm.employee.import");
    assertPermission(ctx, "hrm.employee.create");
    return (
      <section className="grid gap-4" aria-labelledby="import-heading">
        <div>
          <h1 id="import-heading" className="text-2xl font-semibold tracking-tight">
            Import employees
          </h1>
          <p className="text-sm text-muted-foreground">
            Upload a CSV file (up to 1 MiB and 1,000 rows). The file is checked first; nothing is saved until you
            confirm, and if any row has a problem no employee is created.
          </p>
        </div>
        <ImportForm />
      </section>
    );
  });
}
