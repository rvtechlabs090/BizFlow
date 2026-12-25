import { z } from "zod";
import { isoDate } from "./employeeSchemas";

export const REPORT_NAMES = ["headcount", "joiners_leavers", "leave_summary", "leave_balances", "probation_due", "birthdays"] as const;
export type ReportName = (typeof REPORT_NAMES)[number];
export const isReportName = (s: string): s is ReportName => (REPORT_NAMES as readonly string[]).includes(s);

/** Longest `joiners_leavers` window, in days (5 years). */
export const MAX_RANGE_DAYS = 5 * 366;

const departmentId = z.uuid("Choose a valid department").optional();
const year = z.coerce.number("Enter a year").int("Enter a whole year").min(2000, "Year must be 2000 or later").max(2100, "Year must be 2100 or earlier");
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

export const headcountParams = z.object({ asOf: isoDate.optional(), departmentId });
export const joinersLeaversParams = z
  .object({ from: isoDate.optional(), to: isoDate.optional(), departmentId })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { path: ["to"], message: "End date must not be before the start date" })
  .refine((v) => !v.from || !v.to || dayNumber(v.to) - dayNumber(v.from) <= MAX_RANGE_DAYS, {
    path: ["to"],
    message: "The date range can be at most 5 years",
  });
export const yearParams = z.object({ year: year.optional(), departmentId });
export const probationParams = z.object({
  withinDays: z.coerce.number("Enter a number of days").int("Enter whole days").min(1, "At least 1 day").max(90, "At most 90 days").optional(),
  departmentId,
});
export const birthdayParams = z.object({
  month: z.coerce.number("Enter a month").int("Enter a month from 1 to 12").min(1, "Month must be 1 to 12").max(12, "Month must be 1 to 12").optional(),
  departmentId,
});

export const REPORT_SCHEMAS = {
  headcount: headcountParams,
  joiners_leavers: joinersLeaversParams,
  leave_summary: yearParams,
  leave_balances: yearParams,
  probation_due: probationParams,
  birthdays: birthdayParams,
} as const;

/** Drops blank values (empty form fields) so optional parameters stay optional. */
export function dropBlank(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object") return {};
  return Object.fromEntries(Object.entries(input).filter(([, v]) => v !== "" && v !== undefined && v !== null));
}
