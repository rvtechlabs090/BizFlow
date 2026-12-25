import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { NotFoundError } from "@/lib/errors";
import { assertModule, assertPermission } from "@/modules/core";
import { getEmployee } from "@/modules/hrm";
import { orForbidden } from "../../../../_lib/forbidden";
import { getCtxOrRedirect } from "../../../../_lib/getCtxOrRedirect";
import { EmployeeForm } from "../../_components/EmployeeForm";
import { isUuid } from "../../_components/helpers";
import { loadManagerOptions, loadPickers } from "../../_components/lookups";

export const metadata: Metadata = { title: "Edit employee" };

export default async function EditEmployeePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const ctx = await getCtxOrRedirect();
  let page: Awaited<ReturnType<typeof orForbidden>>;
  try {
    page = await orForbidden(async () => {
      assertModule(ctx, "hrm");
      assertPermission(ctx, "hrm.employee.update");
      const e = await getEmployee(ctx, id);
      if (["resigned", "terminated", "retired"].includes(e.status)) {
        return (
          <p role="status" className="rounded-lg border px-3 py-2 text-sm">
            {e.fullName} has left, so the record can no longer be edited.
          </p>
        );
      }
      const canSensitive = ctx.permissions.has("hrm.employee.sensitive.read");
      const [pickers, managers] = await Promise.all([loadPickers(ctx),
        ctx.permissions.has("hrm.employee.read") ? loadManagerOptions(ctx) : Promise.resolve([]),
      ]);
      return (
        <section className="grid gap-4" aria-labelledby="edit-employee-heading">
          <h1 id="edit-employee-heading" className="text-2xl font-semibold tracking-tight">
            Edit {e.fullName}
          </h1>
          <EmployeeForm
            options={{ ...pickers, managers, canSensitive }}
            current={{ departmentName: e.departmentName, designationTitle: e.designationTitle, branchName: e.branchName, managerName: e.managerName }}
            employee={{
              id: e.id,
              employeeNo: e.employeeNo,
              firstName: e.firstName,
              lastName: e.lastName,
              email: e.email,
              phone: e.phone,
              address: e.address,
              gender: e.gender,
              maritalStatus: e.maritalStatus,
              departmentId: e.departmentId,
              designationId: e.designationId,
              branchId: e.branchId,
              managerEmployeeId: e.managerEmployeeId,
              employmentType: e.employmentType,
              joinedOn: e.joinedOn,
              probationEndsOn: e.probationEndsOn,
              nic: canSensitive ? e.nic : null,
              dob: canSensitive ? e.dob : null,
              bankName: canSensitive ? e.bankName : null,
              bankBranch: canSensitive ? e.bankBranch : null,
              bankAccountNo: canSensitive ? e.bankAccountNo : null,
            }}
          />
        </section>
      );
    });
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  return page;
}
