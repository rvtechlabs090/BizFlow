import type { Metadata } from "next";
import Link from "next/link";
import { CalendarPlusIcon } from "lucide-react";
import { DataTable, type DataTableRow } from "@/components/data-table/DataTable";
import { EmptyState } from "@/components/feedback/EmptyState";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { assertModule } from "@/modules/core";
import { currentLeaveDate, getMyBalances, listLeaveRequests } from "@/modules/hrm";
import { ForbiddenError } from "@/lib/errors";
import { orForbidden } from "../../_lib/forbidden";
import { getCtxOrRedirect } from "../../_lib/getCtxOrRedirect";
import { BalanceCards } from "./_components/BalanceCards";
import { CancelButton } from "./_components/CancelButton";
import { formatDays, formatRange, humanize, parseLeaveQuery } from "./_components/helpers";

export const metadata: Metadata = { title: "My leave" };

const ANY = ["hrm.leave.apply", "hrm.leave.read", "hrm.leave.approve", "hrm.leave.manage", "hrm.leave.type.manage"];
const statusVariant = { pending: "secondary", approved: "default", rejected: "outline", cancelled: "outline" } as const;

export default async function LeavePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    assertModule(ctx, "hrm");
    if (!ANY.some((c) => ctx.permissions.has(c))) throw new ForbiddenError("PERMISSION_DENIED", "Permission denied");
    const has = (c: string) => ctx.permissions.has(c);
    const canApply = has("hrm.leave.apply") || has("hrm.leave.manage");
    const hasOwn = has("hrm.leave.apply") || has("hrm.leave.read");
    const links = [
      canApply && { href: "/leave/apply", label: "Apply for leave", primary: true },
      has("hrm.leave.approve") && { href: "/leave/approvals", label: "Approvals" },
      has("hrm.leave.read") && { href: "/leave/calendar", label: "Team calendar" },
      (has("hrm.leave.manage") || has("hrm.leave.read")) && { href: "/leave/balances", label: "Balances" },
      has("hrm.leave.type.manage") && { href: "/leave/types", label: "Leave types" },
    ].filter((l): l is { href: string; label: string; primary?: boolean } => !!l);

    const q = parseLeaveQuery(await searchParams);
    const linked = !!ctx.employeeId;
    const [balances, list] =
      hasOwn && linked
        ? await Promise.all([getMyBalances(ctx), listLeaveRequests(ctx, { mine: true, page: q.page, pageSize: q.pageSize, status: q.status })])
        : [[], { rows: [], total: 0 }];
    const year = balances[0]?.year;
    // Tenant-timezone today: approved leave that already started can only be cancelled by HR (the server decides).
    const today = hasOwn && linked ? await currentLeaveDate(ctx) : "";
    const canManage = has("hrm.leave.manage");

    const rows: DataTableRow[] = list.rows.map((r) => {
      const range = formatRange(r.fromDate, r.toDate, r.halfDayPart);
      return {
        id: r.id,
        cells: {
          type: r.leaveTypeName,
          dates: range,
          days: formatDays(r.days),
          status: <Badge variant={statusVariant[r.status]}>{humanize(r.status)}</Badge>,
          reason: r.reason ?? "None",
          note: r.decisionNote ?? "None",
          actions:
            r.status === "pending" || (r.status === "approved" && (canManage || r.fromDate >= today)) ? (
              <div className="flex justify-end">
                <CancelButton requestId={r.id} label={`${r.leaveTypeName} ${range}`} approved={r.status === "approved"} />
              </div>
            ) : null,
        },
      };
    });

    return (
      <section className="grid gap-6" aria-labelledby="leave-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 id="leave-heading" className="text-2xl font-semibold tracking-tight">
            Leave
          </h1>
          <nav aria-label="Leave sections" className="flex flex-wrap gap-2">
            {links.map((l) => (
              <Link key={l.href} href={l.href} className={buttonVariants({ variant: l.primary ? "default" : "outline" })}>
                {l.primary && <CalendarPlusIcon aria-hidden="true" data-icon="inline-start" />}
                {l.label}
              </Link>
            ))}
          </nav>
        </div>
        {hasOwn && !linked ? (
          <EmptyState title="No employee record" description="Your login is not linked to an employee record. Ask HR." />
        ) : hasOwn ? (
          <>
            <div className="grid gap-3">
              <h2 className="text-lg font-medium">{year ? `Balances for ${year}` : "Balances"}</h2>
              {balances.length === 0 ? (
                <p className="text-sm text-muted-foreground">No leave types are set up yet. Ask HR.</p>
              ) : (
                <BalanceCards balances={balances} year={balances[0]!.year} />
              )}
            </div>
            <div className="grid gap-3">
              <h2 className="text-lg font-medium">My requests</h2>
              <DataTable
                caption="My leave requests"
                searchable={false}
                columns={[
                  { key: "type", header: "Type" },
                  { key: "dates", header: "Dates" },
                  { key: "days", header: "Days" },
                  { key: "status", header: "Status" },
                  { key: "reason", header: "Reason" },
                  { key: "note", header: "Decision note" },
                  { key: "actions", header: <span className="sr-only">Actions</span> },
                ]}
                rows={rows}
                total={list.total}
                page={q.page}
                pageSize={q.pageSize}
                emptyTitle="No leave requests yet"
                emptyDescription={canApply ? "Apply for leave and it will appear here." : undefined}
              />
            </div>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Use the links above to manage leave for your team.</p>
        )}
      </section>
    );
  });
}
