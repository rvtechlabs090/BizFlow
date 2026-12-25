import { NotFoundError, ValidationError } from "@/lib/errors";
import { assertModule, assertPermission, getAppDb, withTenant, type Db, type RequestContext } from "@/modules/core";
import { tenantTimezone } from "../repo/employeeRepo";
import {
  birthdayRows,
  headcountRows,
  joinersLeaversRows,
  leaveBalanceRows,
  leaveSummaryRows,
  probationDueRows,
  type ReportRow,
} from "../repo/reportRepo";
import { parseOrThrow } from "../validation/employeeSchemas";
import { MAX_RANGE_DAYS, REPORT_SCHEMAS, dropBlank, type ReportName } from "../validation/reportSchemas";
import { todayIn } from "./dates";

const REPORT = "hrm.report.read";
const SENSITIVE = "hrm.employee.sensitive.read";
/** Rows returned by one report; more rows than this are cut and flagged `truncated`. */
export const REPORT_MAX_ROWS = 10_000;

export type ReportColumn = { key: string; label: string };
export type Report = {
  name: ReportName;
  title: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  generatedAt: string;
  /** Date of generation in the tenant's timezone (used for export filenames). */
  generatedOn: string;
  truncated: boolean;
  /** Set when a column's values are approximations the viewer should be told about. */
  note?: string;
};

const c = (key: string, label: string): ReportColumn => ({ key, label });
export const REPORT_DEFS: Record<ReportName, { title: string; columns: ReportColumn[] }> = {
  headcount: {
    title: "Headcount",
    columns: [c("department", "Department"), c("employmentType", "Employment type"), c("status", "Status"), c("count", "Employees")],
  },
  joiners_leavers: {
    title: "Joiners and leavers",
    columns: [c("type", "Event"), c("date", "Date"), c("employeeNo", "Employee no."), c("employeeName", "Name"), c("department", "Department")],
  },
  leave_summary: {
    title: "Leave summary",
    columns: [c("department", "Department"), c("leaveType", "Leave type"), c("taken", "Days taken"), c("pending", "Days pending")],
  },
  leave_balances: {
    title: "Leave balances",
    columns: [
      c("employeeNo", "Employee no."),
      c("employeeName", "Name"),
      c("department", "Department"),
      c("leaveType", "Leave type"),
      c("entitled", "Entitled"),
      c("carried", "Carried"),
      c("adjusted", "Adjusted"),
      c("taken", "Taken"),
      c("pending", "Pending"),
      c("available", "Available"),
    ],
  },
  probation_due: {
    title: "Probation due",
    columns: [c("employeeNo", "Employee no."), c("employeeName", "Name"), c("department", "Department"), c("joinedOn", "Joined on"), c("probationEndsOn", "Probation ends on"), c("overdue", "Overdue")],
  },
  birthdays: {
    title: "Birthdays",
    columns: [c("dayOfMonth", "Day of month"), c("employeeNo", "Employee no."), c("employeeName", "Name"), c("department", "Department")],
  },
};

const addDaysIso = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Needs `hrm.report.read`; only employees inside the caller's scope are counted or listed. `birthdays`
 * additionally needs `hrm.employee.sensitive.read` (otherwise `NotFoundError`) and returns the day of
 * the month only. Never contains NIC, date of birth, bank, salary, email, phone or address.
 */
export async function getReport(
  ctx: RequestContext,
  name: ReportName,
  params: unknown,
  db: Db = getAppDb(),
  opts: { maxRows?: number } = {},
): Promise<Report> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, REPORT);
  const def = REPORT_DEFS[name];
  if (!def) throw new NotFoundError("Report not found");
  if (name === "birthdays" && !ctx.permissions.has(SENSITIVE)) throw new NotFoundError("Report not found");
  const p = parseOrThrow(REPORT_SCHEMAS[name], dropBlank(params)) as Record<string, string | number | undefined>;
  const max = opts.maxRows ?? REPORT_MAX_ROWS;
  const limit = max + 1;
  const departmentId = p.departmentId as string | undefined;

  let todayLocal = "";
  const rows = await withTenant(
    ctx.tenantId,
    async (tx) => {
      const today = todayIn(await tenantTimezone(tx, ctx.tenantId));
      todayLocal = today;
      const year = Number(today.slice(0, 4));
      const base = { departmentId, limit };
      switch (name) {
        case "headcount":
          return headcountRows(tx, ctx, REPORT, { ...base, asOf: (p.asOf as string | undefined) ?? today });
        case "joiners_leavers": {
          const to = (p.to as string | undefined) ?? today;
          const from = (p.from as string | undefined) ?? `${to.slice(0, 4)}-01-01`;
          if (from > to) throw new ValidationError({ from: ["Start date must not be after the end date"] });
          if (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > MAX_RANGE_DAYS * 86_400_000) {
            throw new ValidationError({ from: ["The date range can be at most 5 years"] });
          }
          return joinersLeaversRows(tx, ctx, REPORT, { ...base, from, to });
        }
        case "leave_summary":
          return leaveSummaryRows(tx, ctx, REPORT, { ...base, year: (p.year as number | undefined) ?? year });
        case "leave_balances":
          return leaveBalanceRows(tx, ctx, REPORT, { ...base, year: (p.year as number | undefined) ?? year });
        case "probation_due":
          return probationDueRows(tx, ctx, REPORT, { ...base, today, until: addDaysIso(today, (p.withinDays as number | undefined) ?? 30) });
        case "birthdays":
          return birthdayRows(tx, ctx, REPORT, { ...base, month: (p.month as number | undefined) ?? Number(today.slice(5, 7)) });
      }
    },
    db,
  );
  const truncated = rows.length > max;
  let columns = def.columns;
  let note: string | undefined;
  if (name === "headcount" && p.asOf && p.asOf !== todayLocal) {
    // No status history exists: for a past date the status column is the current one, except that people who left later show as active.
    note = "Status for a past date is approximate: people who have since left are shown as active.";
    columns = columns.map((col) => (col.key === "status" ? { ...col, label: "Status (approximate for past dates)" } : col));
  }
  return {
    name,
    title: def.title,
    columns,
    rows: truncated ? rows.slice(0, max) : rows,
    generatedAt: new Date().toISOString(),
    generatedOn: todayLocal,
    truncated,
    ...(note ? { note } : {}),
  };
}
