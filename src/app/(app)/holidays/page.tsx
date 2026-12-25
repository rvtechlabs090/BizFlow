import type { Metadata } from "next";
import { EmptyState } from "@/components/feedback/EmptyState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { assertModule, assertPermission } from "@/modules/core";
import { currentHolidayYear, listHolidays } from "@/modules/hrm";
import { orForbidden } from "../../_lib/forbidden";
import { firstParam } from "../../_lib/form";
import { getCtxOrRedirect } from "../../_lib/getCtxOrRedirect";
import { DeleteHolidayButton, HolidayDialog, SeedTemplateButton } from "./HolidayDialogs";
import { HOLIDAY_TYPE_OPTIONS } from "./holidayTypes";

export const metadata: Metadata = { title: "Holidays" };

const typeLabel = new Map(HOLIDAY_TYPE_OPTIONS.map((o) => [o.value, o.label]));
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: "UTC" });

function parseYear(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 2000 && n <= 2100 ? n : fallback;
}

export default async function HolidaysPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    assertModule(ctx, "hrm");
    assertPermission(ctx, "hrm.holiday.read");
    const canManage = ctx.permissions.has("hrm.holiday.manage");
    const year = parseYear(firstParam((await searchParams).year), await currentHolidayYear(ctx));
    const holidays = await listHolidays(ctx, year);
    return (
      <section className="grid gap-4" aria-labelledby="holidays-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 id="holidays-heading" className="text-2xl font-semibold tracking-tight">
            Holidays
          </h1>
          {canManage && (
            <div className="flex flex-wrap gap-2">
              <SeedTemplateButton year={year} />
              <HolidayDialog defaultYear={year} />
            </div>
          )}
        </div>
        <form method="get" className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor="holiday-year">Year</Label>
            <Input id="holiday-year" name="year" type="number" min={2000} max={2100} defaultValue={year} className="w-28" />
          </div>
          <Button type="submit" variant="outline">
            Show
          </Button>
        </form>
        <p className="text-sm text-muted-foreground">
          Holidays apply to every employee and are not counted as leave days. The fixed-date template is an unverified draft. Poya days, Vesak, Eid, Deepavali
          and other holidays vary every year, so add them by hand.
        </p>
        {holidays.length === 0 ? (
          <EmptyState
            title={`No holidays for ${year}`}
            description="Add the holidays your business observes so leave is counted correctly."
            action={canManage ? <HolidayDialog defaultYear={year} /> : undefined}
          />
        ) : (
          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <caption className="sr-only">Holidays in {year}</caption>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Day</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Type</TableHead>
                  {canManage && (
                    <TableHead>
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {holidays.map((h) => (
                  <TableRow key={h.id}>
                    <TableCell>{h.date}</TableCell>
                    <TableCell>{weekday.format(new Date(`${h.date}T00:00:00Z`))}</TableCell>
                    <TableCell className="font-medium">{h.name}</TableCell>
                    <TableCell>{typeLabel.get(h.type) ?? h.type}</TableCell>
                    {canManage && (
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-2">
                          <HolidayDialog defaultYear={year} holiday={{ id: h.id, date: h.date, name: h.name, type: h.type }} />
                          <DeleteHolidayButton id={h.id} name={h.name} />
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
