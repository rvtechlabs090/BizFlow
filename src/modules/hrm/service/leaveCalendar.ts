import { z } from "zod";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import { assertModule, assertPermission, getAppDb, withTenant, type Db, type RequestContext } from "@/modules/core";
import { loadWeeklyOffDays, listHolidayRows } from "../repo/holidayRepo";
import { tenantTimezone } from "../repo/employeeRepo";
import { employeeScopeWhere } from "../repo/leaveRepo";
import { listApprovedLeaveInMonth } from "../repo/leaveCalendarRepo";
import { parseOrThrow } from "../validation/leaveSchemas";
import { todayIn } from "./dates";
import { LEAVE_HORIZON_DAYS } from "./leave";
import { isoWeekday, parseIsoDate, workingDaysFor } from "./workingDays";

const READ = "hrm.leave.read";
const APPLY = "hrm.leave.apply";
const MANAGE = "hrm.leave.manage";
/** Most calendar rows a month query returns (a month of approved leave for one tenant). */
export const LEAVE_CALENDAR_CAP = 2000;
const DAY_MS = 86_400_000;

export type LeaveCalendarEntry = {
  employeeId: string;
  name: string;
  requests: { from: string; to: string; days: number; halfDayPart: "first" | "second" | null; typeCode: string; typeName: string }[];
};

const monthSchema = z.strictObject({
  month: z.string("Choose a month").regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Choose a month (YYYY-MM)"),
});

/** Last calendar day of a `YYYY-MM` month (UTC arithmetic on calendar dates, no timezone shift). */
export function monthEnd(month: string): string {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/**
 * Approved leave overlapping `month` ('YYYY-MM') for the employees inside the caller's `hrm.leave.read`
 * scope (department managers: their department; own scope: themself). Only employee name, dates, type
 * and half-day part are returned (`truncated` is true when more than `cap` requests matched and the rest were left out): never the reason, decision note or any sensitive employee field.
 */
export async function listLeaveCalendar(
  ctx: RequestContext,
  input: unknown,
  db: Db = getAppDb(),
  cap: number = LEAVE_CALENDAR_CAP,
): Promise<{ entries: LeaveCalendarEntry[]; truncated: boolean }> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, READ);
  const { month } = parseOrThrow(monthSchema, input);
  const first = `${month}-01`;
  const last = monthEnd(month);
  const year = Number(month.slice(0, 4));
  if (year < 2000 || year > 2100) throw new ValidationError({ month: ["Year must be 2000-2100"] });
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const fetched = await listApprovedLeaveInMonth(tx, employeeScopeWhere(ctx, READ), first, last, cap + 1);
      const truncated = fetched.length > cap;
      const rows = truncated ? fetched.slice(0, cap) : fetched;
      const out = new Map<string, LeaveCalendarEntry>();
      for (const r of rows) {
        let e = out.get(r.employeeId);
        if (!e) out.set(r.employeeId, (e = { employeeId: r.employeeId, name: r.name, requests: [] }));
        e.requests.push({
          from: r.from,
          to: r.to,
          days: Number(r.days),
          halfDayPart: r.halfDayPart,
          typeCode: r.typeCode,
          typeName: r.typeName,
        });
      }
      return { entries: [...out.values()], truncated };
    },
    db,
  );
}

/** `YYYY-MM` of today in the tenant's timezone. Needs `hrm.leave.read`. */
export async function currentLeaveMonth(ctx: RequestContext, db: Db = getAppDb()): Promise<string> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, READ);
  return withTenant(ctx.tenantId, async (tx) => todayIn(await tenantTimezone(tx, ctx.tenantId)).slice(0, 7), db);
}

export type MonthNonWorkingDays = { weeklyOffDays: number[]; holidays: { date: string; name: string }[] };

/** Weekly-off days and the holidays of `month`, for marking the calendar. Needs `hrm.leave.read` (no holiday permission). */
export async function listMonthNonWorkingDays(ctx: RequestContext, input: unknown, db: Db = getAppDb()): Promise<MonthNonWorkingDays> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, READ);
  const { month } = parseOrThrow(monthSchema, input);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const [weeklyOffDays, hols] = await Promise.all([loadWeeklyOffDays(tx, ctx.tenantId), listHolidayRows(tx, `${month}-01`, monthEnd(month))]);
      return { weeklyOffDays, holidays: hols.map((h) => ({ date: h.date, name: h.name })) };
    },
    db,
  );
}

const addDays = (iso: string, n: number) => new Date(parseIsoDate(iso) + n * DAY_MS).toISOString().slice(0, 10);

/** `YYYY-MM-DD` of today in the tenant's timezone. Needs any leave permission (apply, read or manage). */
export async function currentLeaveDate(ctx: RequestContext, db: Db = getAppDb()): Promise<string> {
  assertModule(ctx, "hrm");
  if (![APPLY, READ, MANAGE].some((c) => ctx.permissions.has(c))) throw new ForbiddenError("PERMISSION_DENIED", "Permission denied");
  return withTenant(ctx.tenantId, async (tx) => todayIn(await tenantTimezone(tx, ctx.tenantId)), db);
}

export type LeaveDaysPreview = {
  /** Hints the server would turn into errors on submit (years, past start, horizon). */
  warnings: string[];
  days: number;
  /** Dates in the range that are not counted, with why ("Weekly off day" or the holiday's name). */
  nonWorkingReasons: { date: string; reason: string }[];
};

const previewSchema = z.strictObject({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the start date (YYYY-MM-DD)"),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the end date (YYYY-MM-DD)"),
  half: z.boolean().optional(),
});

/**
 * Working days a request for `from..to` would count (the server is authoritative; the apply form shows
 * this as a hint). Needs `hrm.leave.apply` or `hrm.leave.manage`. Nothing is written.
 */
export async function previewLeaveDays(ctx: RequestContext, input: unknown, db: Db = getAppDb()): Promise<LeaveDaysPreview> {
  assertModule(ctx, "hrm");
  if (!ctx.permissions.has(APPLY) && !ctx.permissions.has(MANAGE)) throw new ForbiddenError("PERMISSION_DENIED", "Permission denied");
  const v = parseOrThrow(previewSchema, input);
  parseIsoDate(v.from, "from");
  parseIsoDate(v.to, "to");
  if (v.to < v.from) throw new ValidationError({ to: ["The end date cannot be before the start date"] });
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const days = await workingDaysFor(tx, ctx.tenantId, v.from, v.to, !!v.half);
      const [off, hols] = await Promise.all([loadWeeklyOffDays(tx, ctx.tenantId), listHolidayRows(tx, v.from, v.to)]);
      const holidayName = new Map(hols.map((h) => [h.date, h.name]));
      const reasons: { date: string; reason: string }[] = [];
      const start = parseIsoDate(v.from);
      const span = (parseIsoDate(v.to) - start) / DAY_MS + 1;
      for (let i = 0; i < span && reasons.length < 60; i++) {
        const date = new Date(start + i * DAY_MS).toISOString().slice(0, 10);
        if (off.includes(isoWeekday(date))) reasons.push({ date, reason: holidayName.get(date) ?? "Weekly off day" });
        else if (holidayName.has(date)) reasons.push({ date, reason: holidayName.get(date)! });
      }
      const warnings: string[] = [];
      const today = todayIn(await tenantTimezone(tx, ctx.tenantId));
      if (v.from.slice(0, 4) !== v.to.slice(0, 4)) warnings.push("A request cannot span two calendar years. Split it at 31 December.");
      if (v.from < today && !ctx.permissions.has(MANAGE)) warnings.push("Leave cannot start in the past.");
      if (v.to > addDays(today, LEAVE_HORIZON_DAYS)) warnings.push(`Leave cannot end more than ${LEAVE_HORIZON_DAYS} days ahead.`);
      return { days, nonWorkingReasons: reasons, warnings };
    },
    db,
  );
}
