import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/feedback/EmptyState";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ValidationError } from "@/lib/errors";
import { assertModule, assertPermission } from "@/modules/core";
import { REPORT_DEFS, REPORT_NAMES, getReport, isReportName, listDepartments, type ReportName } from "@/modules/hrm";
import { orForbidden } from "../../../_lib/forbidden";
import { firstParam } from "../../../_lib/form";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";

export const metadata: Metadata = { title: "HR reports" };

/** Filter fields each report understands (the same names the API takes). */
const FIELDS: Record<ReportName, { name: string; label: string; type: "date" | "number" | "department"; min?: number; max?: number }[]> = {
  headcount: [{ name: "asOf", label: "As of", type: "date" }],
  joiners_leavers: [
    { name: "from", label: "From", type: "date" },
    { name: "to", label: "To", type: "date" },
  ],
  leave_summary: [{ name: "year", label: "Year", type: "number", min: 2000, max: 2100 }],
  leave_balances: [{ name: "year", label: "Year", type: "number", min: 2000, max: 2100 }],
  probation_due: [{ name: "withinDays", label: "Ending within (days)", type: "number", min: 1, max: 90 }],
  birthdays: [{ name: "month", label: "Month (1-12)", type: "number", min: 1, max: 12 }],
};

export default async function HrReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    assertModule(ctx, "hrm");
    assertPermission(ctx, "hrm.report.read");
    const sp = await searchParams;
    const canBirthdays = ctx.permissions.has("hrm.employee.sensitive.read");
    const available = REPORT_NAMES.filter((n) => n !== "birthdays" || canBirthdays);
    const requested = firstParam(sp.report) ?? "headcount";
    const name: ReportName = isReportName(requested) && available.includes(requested) ? requested : "headcount";

    const fields = [...FIELDS[name], { name: "departmentId", label: "Department", type: "department" as const }];
    const values: Record<string, string> = {};
    for (const f of fields) {
      const v = firstParam(sp[f.name]);
      if (v) values[f.name] = v.slice(0, 64);
    }
    const departments = ctx.permissions.has("hrm.department.read") ? await listDepartments(ctx) : [];

    let report: Awaited<ReturnType<typeof getReport>> | null = null;
    let errors: string[] = [];
    try {
      report = await getReport(ctx, name, values);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      errors = Object.values(err.fieldErrors).flat();
    }
    const csvHref = `/api/hrm/reports/${name}?${new URLSearchParams({ format: "csv", ...values }).toString()}`;

    return (
      <section className="grid gap-4" aria-labelledby="hr-reports-heading">
        <h1 id="hr-reports-heading" className="text-2xl font-semibold tracking-tight">
          HR reports
        </h1>
        <nav aria-label="Reports" className="flex flex-wrap gap-2">
          {available.map((n) => (
            <Link
              key={n}
              href={`/reports/hr?report=${n}`}
              aria-current={n === name ? "page" : undefined}
              className={buttonVariants({ variant: n === name ? "default" : "outline" })}
            >
              {REPORT_DEFS[n].title}
            </Link>
          ))}
        </nav>
        <form method="get" className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="report" value={name} />
          {fields.map((f) => (
            <div key={f.name} className="grid gap-1.5">
              <Label htmlFor={`rep-${f.name}`}>{f.label}</Label>
              {f.type === "department" ? (
                departments.length > 0 && (
                  <select
                    id={`rep-${f.name}`}
                    name={f.name}
                    defaultValue={values[f.name] ?? ""}
                    className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm"
                  >
                    <option value="">All departments</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                )
              ) : (
                <Input id={`rep-${f.name}`} name={f.name} type={f.type} min={f.min} max={f.max} defaultValue={values[f.name] ?? ""} className="w-40" />
              )}
            </div>
          ))}
          <Button type="submit" variant="outline">
            Show
          </Button>
          {report && (
            <a href={csvHref} download className={buttonVariants()}>
              Download CSV
            </a>
          )}
        </form>
        {errors.length > 0 && (
          <p role="alert" className="text-sm text-destructive">
            {errors.join(" ")}
          </p>
        )}
        {report && (
          <>
            {report.note && (
              <p role="note" className="text-sm text-muted-foreground">
                {report.note}
              </p>
            )}
            {report.truncated && (
              <p role="status" className="text-sm text-muted-foreground">
                This report is longer than {report.rows.length.toLocaleString("en-GB")} rows and has been cut. Narrow the filters to see the rest.
              </p>
            )}
            {report.rows.length === 0 ? (
              <EmptyState title="No rows" description="Nothing matches these filters inside the people you can see." />
            ) : (
              <div className="overflow-x-auto rounded-xl border">
                <Table>
                  <caption className="sr-only">{report.title}</caption>
                  <TableHeader>
                    <TableRow>
                      {report.columns.map((c) => (
                        <TableHead key={c.key}>{c.label}</TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.rows.map((r, i) => (
                      <TableRow key={i}>
                        {report.columns.map((c) => (
                          <TableCell key={c.key}>{r[c.key] ?? ""}</TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            <p className="text-xs text-muted-foreground">Generated {report.generatedAt.slice(0, 16).replace("T", " ")} UTC. Reports show only people inside your access.</p>
          </>
        )}
      </section>
    );
  });
}
