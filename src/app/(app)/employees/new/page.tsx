import type { Metadata } from "next";
import { assertModule, assertPermission } from "@/modules/core";
import { orForbidden } from "../../../_lib/forbidden";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";
import { EmployeeForm } from "../_components/EmployeeForm";
import { loadManagerOptions, loadPickers } from "../_components/lookups";

export const metadata: Metadata = { title: "Add employee" };

export default async function NewEmployeePage() {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    assertModule(ctx, "hrm");
    assertPermission(ctx, "hrm.employee.create");
    const [pickers, managers] = await Promise.all([
      loadPickers(ctx),
      ctx.permissions.has("hrm.employee.read") ? loadManagerOptions(ctx) : Promise.resolve([]),
    ]);
    return (
      <section className="grid gap-4" aria-labelledby="new-employee-heading">
        <h1 id="new-employee-heading" className="text-2xl font-semibold tracking-tight">
          Add employee
        </h1>
        <EmployeeForm options={{ ...pickers, managers, canSensitive: ctx.permissions.has("hrm.employee.sensitive.read") }} />
      </section>
    );
  });
}
