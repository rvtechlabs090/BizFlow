import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/feedback/EmptyState";
import { assertModule } from "@/modules/core";
import { ForbiddenError } from "@/lib/errors";
import { getMyBalances, listEmployees, listLeaveTypes } from "@/modules/hrm";
import { orForbidden } from "../../../_lib/forbidden";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";
import { ApplyForm, type EmployeeOption, type TypeOption } from "../_components/ApplyForm";

export const metadata: Metadata = { title: "Apply for leave" };

export default async function ApplyLeavePage() {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    assertModule(ctx, "hrm");
    const canManage = ctx.permissions.has("hrm.leave.manage");
    if (!ctx.permissions.has("hrm.leave.apply") && !canManage) throw new ForbiddenError("PERMISSION_DENIED", "Permission denied");
    const linked = !!ctx.employeeId;
    if (!linked && !canManage) {
      return (
        <section className="grid gap-4" aria-labelledby="apply-heading">
          <h1 id="apply-heading" className="text-2xl font-semibold tracking-tight">
            Apply for leave
          </h1>
          <EmptyState title="No employee record" description="Your login is not linked to an employee record. Ask HR." />
        </section>
      );
    }
    const [leaveTypes, balances, people] = await Promise.all([
      listLeaveTypes(ctx),
      linked ? getMyBalances(ctx).catch(() => []) : Promise.resolve([]),
      canManage && ctx.permissions.has("hrm.employee.read")
        ? listEmployees(ctx, { status: "active", pageSize: 100 }).then((r) => r.rows)
        : Promise.resolve([]),
    ]);
    const byType = new Map(balances.map((b) => [b.leaveTypeId, b]));
    const types: TypeOption[] = leaveTypes.map((t) => {
      const b = byType.get(t.id);
      return {
        id: t.id,
        name: t.name,
        code: t.code,
        halfDayAllowed: t.halfDayAllowed,
        requiresDocumentAfterDays: t.requiresDocumentAfterDays,
        available: b ? b.available : null,
        unlimited: !t.paid || t.allowNegative,
      };
    });
    const employees: EmployeeOption[] | undefined = canManage
      ? people.filter((e) => e.id !== ctx.employeeId).map((e) => ({ id: e.id, label: `${e.fullName} (${e.employeeNo})` }))
      : undefined;
    return (
      <section className="grid max-w-2xl gap-4" aria-labelledby="apply-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 id="apply-heading" className="text-2xl font-semibold tracking-tight">
            Apply for leave
          </h1>
          <Link href="/leave" className="text-sm underline-offset-4 hover:underline">
            Back to my leave
          </Link>
        </div>
        <p className="text-sm text-muted-foreground">
          A request cannot span two calendar years, and weekly off days and holidays are not counted. Your approver is notified in the app.
        </p>
        {types.length === 0 ? (
          <EmptyState title="No leave types available" description="Ask HR to set up leave types." />
        ) : (
          <ApplyForm types={types} employees={employees} ownEmployee={linked} />
        )}
      </section>
    );
  });
}
