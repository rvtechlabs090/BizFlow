import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { EmptyState } from "@/components/feedback/EmptyState";
import { buttonVariants } from "@/components/ui/button";
import { assertModule, assertPermission } from "@/modules/core";
import { currentLeaveMonth, LEAVE_CALENDAR_CAP, listLeaveCalendar, listMonthNonWorkingDays } from "@/modules/hrm";
import { orForbidden } from "../../../_lib/forbidden";
import { firstParam } from "../../../_lib/form";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";
import { dayStatus, formatDays, formatRange, monthDays, monthLabel, parseMonth, shiftMonth } from "../_components/helpers";

export const metadata: Metadata = { title: "Team leave calendar" };

const cellClass = { leave: "bg-primary/20 font-medium", half: "bg-primary/10", holiday: "bg-amber-500/20", off: "bg-muted", none: "" } as const;

export default async function LeaveCalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    assertModule(ctx, "hrm");
    assertPermission(ctx, "hrm.leave.read");
    const month = parseMonth(firstParam((await searchParams).month), await currentLeaveMonth(ctx));
    const [{ entries: people, truncated }, nonWorking] = await Promise.all([listLeaveCalendar(ctx, { month }), listMonthNonWorkingDays(ctx, { month })]);
    const days = monthDays(month);
    const holidays = new Map(nonWorking.holidays.map((h) => [h.date, h.name]));
    const prev = shiftMonth(month, -1);
    const next = shiftMonth(month, 1);

    return (
      <section className="grid gap-4" aria-labelledby="calendar-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 id="calendar-heading" className="text-2xl font-semibold tracking-tight">
            Team leave calendar
          </h1>
          <nav aria-label="Month" className="flex items-center gap-2">
            <Link href={`/leave/calendar?month=${prev}`} className={buttonVariants({ variant: "outline", size: "sm" })} aria-label={`Previous month, ${monthLabel(prev)}`}>
              <ChevronLeftIcon aria-hidden="true" />
            </Link>
            <span className="min-w-36 text-center font-medium" aria-live="polite">
              {monthLabel(month)}
            </span>
            <Link href={`/leave/calendar?month=${next}`} className={buttonVariants({ variant: "outline", size: "sm" })} aria-label={`Next month, ${monthLabel(next)}`}>
              <ChevronRightIcon aria-hidden="true" />
            </Link>
          </nav>
        </div>
        <p className="text-sm text-muted-foreground">
          Approved leave for the people you can see. Holidays are marked H and weekly off days are shaded. Reasons are never shown here.
        </p>
        {nonWorking.holidays.length > 0 && (
          <p className="text-sm">
            <span className="font-medium">Holidays:</span> {nonWorking.holidays.map((h) => `${h.date.slice(8)} ${h.name}`).join(", ")}
          </p>
        )}
        {truncated && (
          <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
            Showing the first {LEAVE_CALENDAR_CAP.toLocaleString("en-GB")} entries; some leave is not shown. Narrow the view by choosing another month.
          </p>
        )}
        {people.length === 0 ? (
          <EmptyState title="No approved leave this month" description="Approved leave for the people you can see will appear here." />
        ) : (
          <div className="overflow-x-auto rounded-xl border">
            <table className="w-full border-collapse text-xs">
              <caption className="sr-only">Approved leave in {monthLabel(month)}, one row per employee and one column per day</caption>
              <thead>
                <tr>
                  <th scope="col" className="sticky left-0 z-10 min-w-40 bg-background p-2 text-left text-sm">
                    Employee
                  </th>
                  {days.map((d) => (
                    <th key={d.date} scope="col" className={`min-w-9 p-1 text-center font-normal ${d.weekStart ? "border-l" : ""} ${nonWorking.weeklyOffDays.includes(d.weekday) ? "bg-muted" : ""}`}>
                      <span className="block">{d.day}</span>
                      {nonWorking.weeklyOffDays.includes(d.weekday) && <span className="sr-only">weekly off day</span>}
                      <span className="block text-[10px] text-muted-foreground">{d.short}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.employeeId} className="border-t">
                    <th scope="row" className="sticky left-0 z-10 bg-background p-2 text-left text-sm font-medium">
                      {p.name}
                      <span className="sr-only">
                        . Leave: {p.requests.map((r) => `${r.typeName} ${formatRange(r.from, r.to, r.halfDayPart)} (${formatDays(r.days)})`).join("; ")}
                      </span>
                    </th>
                    {days.map((d) => {
                      const s = dayStatus(d, p.requests, nonWorking.weeklyOffDays, holidays);
                      return (
                        <td key={d.date} title={s.kind === "off" ? undefined : s.label || undefined} className={`p-1 text-center ${d.weekStart ? "border-l" : ""} ${cellClass[s.kind]}`}>
                          <span aria-hidden="true">{s.short}</span>
                          {(s.kind === "leave" || s.kind === "half" || s.kind === "holiday") && <span className="sr-only">{`${d.day}: ${s.label}`}</span>}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Legend">
          <li>Leave type code: approved leave</li>
          <li>AM / PM: first / second half day</li>
          <li>H: holiday</li>
          <li>Shaded: weekly off day</li>
        </ul>
      </section>
    );
  });
}
