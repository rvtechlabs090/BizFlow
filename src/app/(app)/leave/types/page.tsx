import type { Metadata } from "next";
import { EmptyState } from "@/components/feedback/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { assertModule, assertPermission } from "@/modules/core";
import { getHrmSettings, listLeaveTypes, listPolicies } from "@/modules/hrm";
import { orForbidden } from "../../../_lib/forbidden";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";
import { ActiveToggle, DeletePolicyButton, PolicyDialog, SeedTemplateButton, WeeklyOffForm } from "./_components/Controls";
import { LeaveTypeDialog } from "./_components/LeaveTypeDialog";

export const metadata: Metadata = { title: "Leave types" };

const employmentLabel: Record<string, string> = {
  permanent: "Permanent",
  contract: "Contract",
  probation: "Probation",
  intern: "Intern",
  casual: "Casual",
};

export default async function LeaveTypesPage() {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    assertModule(ctx, "hrm");
    assertPermission(ctx, "hrm.leave.type.manage");
    const [types, settings] = await Promise.all([listLeaveTypes(ctx, { includeInactive: true }), getHrmSettings(ctx)]);
    const policies = new Map(await Promise.all(types.map(async (t) => [t.id, await listPolicies(ctx, t.id)] as const)));
    return (
      <section className="grid gap-6" aria-labelledby="leave-types-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 id="leave-types-heading" className="text-2xl font-semibold tracking-tight">
            Leave types
          </h1>
          <div className="flex flex-wrap gap-2">
            <SeedTemplateButton />
            <LeaveTypeDialog />
          </div>
        </div>
        <p className="text-sm text-muted-foreground">
          Draft template: confirm against your policy and the Shop and Office Employees Act. A medical certificate or other document requirement is shown to staff but not enforced yet.
        </p>
        {types.length === 0 ? (
          <EmptyState
            title="No leave types yet"
            description="Add the Sri Lankan draft template or create your own leave types."
            action={<LeaveTypeDialog />}
          />
        ) : (
          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <caption className="sr-only">Leave types</caption>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Code</TableHead>
                  <TableHead>Paid</TableHead>
                  <TableHead className="text-right">Annual days</TableHead>
                  <TableHead className="text-right">Carry forward</TableHead>
                  <TableHead>Half days</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {types.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell className="font-medium">{t.name}</TableCell>
                    <TableCell>{t.code}</TableCell>
                    <TableCell>{t.paid ? "Paid" : "Unpaid"}</TableCell>
                    <TableCell className="text-right">{t.annualDays}</TableCell>
                    <TableCell className="text-right">{t.carryForwardMax}</TableCell>
                    <TableCell>{t.halfDayAllowed ? "Allowed" : "No"}</TableCell>
                    <TableCell>{t.active ? <Badge>Active</Badge> : <Badge variant="outline">Inactive</Badge>}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        <LeaveTypeDialog leaveType={t} />
                        <ActiveToggle id={t.id} name={t.name} active={t.active} />
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {types.map((t) => {
          const rows = policies.get(t.id) ?? [];
          return (
            <div key={t.id} className="grid gap-2" aria-labelledby={`policies-${t.id}`} role="group">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id={`policies-${t.id}`} className="text-lg font-medium">
                  {t.name} policies
                </h2>
                <PolicyDialog leaveTypeId={t.id} leaveTypeName={t.name} />
              </div>
              {rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">No policies: everyone gets {t.annualDays} days.</p>
              ) : (
                <div className="overflow-x-auto rounded-xl border">
                  <Table>
                    <caption className="sr-only">Entitlement policies for {t.name}</caption>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Employment type</TableHead>
                        <TableHead className="text-right">Minimum tenure (months)</TableHead>
                        <TableHead className="text-right">Days</TableHead>
                        <TableHead>
                          <span className="sr-only">Actions</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((p) => (
                        <TableRow key={p.id}>
                          <TableCell>{p.employmentType ? employmentLabel[p.employmentType] : "Any"}</TableCell>
                          <TableCell className="text-right">{p.minTenureMonths}</TableCell>
                          <TableCell className="text-right">{p.days}</TableCell>
                          <TableCell className="text-right">
                            <DeletePolicyButton id={p.id} label={`${t.name} ${p.employmentType ?? "any"} ${p.minTenureMonths} months`} />
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          );
        })}
        <div className="grid max-w-xl gap-3 rounded-xl border p-4">
          <h2 className="text-lg font-medium">Working week</h2>
          <p className="text-sm text-muted-foreground">Leave is counted in working days: these weekdays and public holidays are not counted.</p>
          <WeeklyOffForm weeklyOffDays={settings.weeklyOffDays} />
        </div>
      </section>
    );
  });
}
