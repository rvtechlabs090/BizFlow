import { ValidationError } from "@/lib/errors";
import type { Tx } from "@/modules/core";
import { loadHolidayDatesInRange, loadWeeklyOffDays } from "../repo/holidayRepo";

/** Longest range the calculators accept (a leave request may not span two years anyway). */
export const MAX_RANGE_DAYS = 400;
const DAY_MS = 86_400_000;
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses `YYYY-MM-DD` as a UTC day number; rejects malformed and impossible dates. No time-zone involved. */
export function parseIsoDate(iso: string, field = "date"): number {
  const m = ISO.exec(iso);
  if (!m) throw new ValidationError({ [field]: ["Enter a valid date (YYYY-MM-DD)"] });
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) {
    throw new ValidationError({ [field]: ["Enter a valid date (YYYY-MM-DD)"] });
  }
  return ms;
}

/** ISO weekday of an ISO date: 1=Mon .. 7=Sun (computed in UTC). */
export function isoWeekday(iso: string): number {
  const dow = new Date(parseIsoDate(iso)).getUTCDay(); // 0=Sun
  return dow === 0 ? 7 : dow;
}

export function isWorkingDay(dateIso: string, weeklyOffDays: readonly number[], holidayDates: ReadonlySet<string>): boolean {
  return !weeklyOffDays.includes(isoWeekday(dateIso)) && !holidayDates.has(dateIso);
}

/**
 * Working days in `from..to` inclusive. A holiday on a weekly-off day is counted once (as off).
 * `half` is valid only for a single-day range and yields 0.5 (0 when that day is not a working day).
 */
export function countWorkingDays(
  range: { from: string; to: string },
  weeklyOffDays: readonly number[],
  holidayDates: ReadonlySet<string>,
  half = false,
): number {
  const start = parseIsoDate(range.from, "fromDate");
  const end = parseIsoDate(range.to, "toDate");
  if (end < start) throw new ValidationError({ toDate: ["The end date cannot be before the start date"] });
  const span = (end - start) / DAY_MS + 1;
  if (span > MAX_RANGE_DAYS) throw new ValidationError({ toDate: [`A range cannot exceed ${MAX_RANGE_DAYS} days`] });
  if (half && span !== 1) throw new ValidationError({ toDate: ["A half day must be a single day"] });
  let n = 0;
  for (let i = 0; i < span; i++) {
    const ms = start + i * DAY_MS;
    const dow = new Date(ms).getUTCDay();
    if (weeklyOffDays.includes(dow === 0 ? 7 : dow)) continue;
    if (holidayDates.has(new Date(ms).toISOString().slice(0, 10))) continue;
    n++;
  }
  return half ? (n === 1 ? 0.5 : 0) : n;
}

/** Loads the tenant's weekly-off days and holidays in range (one query each) and counts. Call inside `withTenant`. */
export async function workingDaysFor(tx: Tx, tenantId: string, from: string, to: string, half = false): Promise<number> {
  parseIsoDate(from, "fromDate");
  parseIsoDate(to, "toDate");
  const [off, holidays] = await Promise.all([loadWeeklyOffDays(tx, tenantId), loadHolidayDatesInRange(tx, from, to)]);
  return countWorkingDays({ from, to }, off, holidays, half);
}
