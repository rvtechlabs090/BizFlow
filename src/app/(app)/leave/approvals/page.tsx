import type { Metadata } from "next";
import { DataTable, type DataTableRow } from "@/components/data-table/DataTable";
import { assertModule, assertPermission } from "@/modules/core";
import { getEmployeeBalances, listPendingApprovals, PENDING_APPROVALS_CAP } from "@/modules/hrm";
import { orForbidden } from "../../../_lib/forbidden";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";
import { DecisionDialog } from "../_components/DecisionDialog";
import { formatDays, formatRange, parseLeaveQuery } from "../_components/helpers";

export const metadata: Metadata = { title: "Leave approvals" };

export default async function ApprovalsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    assertModule(ctx, "hrm");
    assertPermission(ctx, "hrm.leave.approve");
    const q = parseLeaveQuery(await searchParams);
    const all = await listPendingApprovals(ctx);
    const slice = all.slice((q.page - 1) * q.pageSize, q.page * q.pageSize);

    // Balance after approval = the applicant's available days (the pending request is already reserved).
    // Shown only to approvers who may also read that employee's balances.
    const after = new Map<string, number | null>();
    await Promise.all(
      [...new Set(slice.map((r) => `${r.employeeId}|${r.fromDate.slice(0, 4)}`))].map(async (k) => {
        const [employeeId, year] = k.split("|") as [string, string];
        try {
          const bs = await getEmployeeBalances(ctx, employeeId, Number(year));
          for (const b of bs) after.set(`${k}|${b.leaveTypeId}`, b.paid && !b.allowNegative ? b.available : null);
        } catch {
          // No balance read permission for this employee: the column shows "Not shown".
        }
      }),
    );

    const rows: DataTableRow[] = slice.map((r) => {
      const range = formatRange(r.fromDate, r.toDate, r.halfDayPart);
      const bal = after.get(`${r.employeeId}|${r.fromDate.slice(0, 4)}|${r.leaveTypeId}`);
      const summary = `${r.leaveTypeName}, ${range}, ${formatDays(r.days)}`;
      return {
        id: r.id,
        cells: {
          applicant: (
            <span>
              <span className="font-medium">{r.employeeName}</span> <span className="text-xs text-muted-foreground">{r.employeeNo}</span>
            </span>
          ),
          type: r.leaveTypeName,
          dates: range,
          days: formatDays(r.days),
          reason: r.reason ?? "None",
          balance: bal === undefined ? "Not shown" : bal === null ? "No limit" : formatDays(bal),
          actions: (
            <div className="flex justify-end gap-2">
              <DecisionDialog requestId={r.id} decision="approve" applicant={r.employeeName} summary={summary} />
              <DecisionDialog requestId={r.id} decision="reject" applicant={r.employeeName} summary={summary} />
            </div>
          ),
        },
      };
    });

    return (
      <section className="grid gap-4" aria-labelledby="approvals-heading">
        <h1 id="approvals-heading" className="text-2xl font-semibold tracking-tight">
          Leave approvals
        </h1>
        <p className="text-sm text-muted-foreground">
          Pending requests from the people you approve for, oldest first. You cannot decide your own requests. Reasons are visible to approvers and the applicant only.
          {all.length >= PENDING_APPROVALS_CAP && ` Only the oldest ${PENDING_APPROVALS_CAP} are shown.`}
        </p>
        <DataTable
          caption="Pending leave requests"
          searchable={false}
          columns={[
            { key: "applicant", header: "Applicant" },
            { key: "type", header: "Type" },
            { key: "dates", header: "Dates" },
            { key: "days", header: "Days" },
            { key: "reason", header: "Reason" },
            { key: "balance", header: "Balance after approval" },
            { key: "actions", header: <span className="sr-only">Actions</span> },
          ]}
          rows={rows}
          total={all.length}
          page={q.page}
          pageSize={q.pageSize}
          emptyTitle="Nothing to approve"
          emptyDescription="New leave requests from your team will appear here."
        />
      </section>
    );
  });
}
