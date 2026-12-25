/** Pure helpers for the leave pages (client- and server-safe). Dates are `YYYY-MM-DD` strings. */
import { formatDate } from "@/lib/format";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
export const LEAVE_STATUSES = ["pending", "approved", "rejected", "cancelled"] as const;
export type LeaveStatusValue = (typeof LEAVE_STATUSES)[number];

const MAX_PAGE = 10000;
export const LEAVE_PAGE_SIZE = 25;
const DAY_MS = 86_400_000;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function humanize(s: string): string {
  const t = s.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** `5 Jan 2026` for a `YYYY-MM-DD` string (no timezone shift); "Not set" otherwise. */
export function formatIsoDate(s: string | null | undefined): string {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return "Not set";
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? "Not set" : formatDate(d);
}

/** `1 day`, `0.5 day`, `2.5 days`. */
export function formatDays(n: number): string {
  const v = Number.isInteger(n) ? String(n) : n.toFixed(1);
  return `${v} ${n === 1 || n === 0.5 ? "day" : "days"}`;
}

/** `10 Mar 2031 to 12 Mar 2031`, or `10 Mar 2031 (first half)` for a half day. */
export function formatRange(from: string, to: string, halfDayPart?: "first" | "second" | null): string {
  if (halfDayPart) return `${formatIsoDate(from)} (${halfDayPart} half)`;
  return from === to ? formatIsoDate(from) : `${formatIsoDate(from)} to ${formatIsoDate(to)}`;
}

export type LeaveListQuery = { page: number; pageSize: number; status?: LeaveStatusValue };

/** Parses list-page search params with bounds and defaults; unknown statuses are ignored. */
export function parseLeaveQuery(sp: Record<string, string | string[] | undefined>): LeaveListQuery {
  const n = Number.parseInt(first(sp.page) ?? "", 10);
  const out: LeaveListQuery = { page: Number.isFinite(n) ? Math.min(Math.max(n, 1), MAX_PAGE) : 1, pageSize: LEAVE_PAGE_SIZE };
  const s = first(sp.status);
  if (s && (LEAVE_STATUSES as readonly string[]).includes(s)) out.status = s as LeaveStatusValue;
  return out;
}

/** `YYYY-MM` for a valid month in 2000-2100, otherwise `fallback`. */
export function parseMonth(raw: string | string[] | undefined, fallback: string): string {
  const v = first(raw);
  const m = v ? /^(\d{4})-(0[1-9]|1[0-2])$/.exec(v) : null;
  if (!m) return fallback;
  const y = Number(m[1]);
  return y >= 2000 && y <= 2100 ? v! : fallback;
}

/** The month `delta` months from `month` (`YYYY-MM`), clamped to 2000-01..2100-12 by returning the input at the edge. */
export function shiftMonth(month: string, delta: number): string {
  const y = Number(month.slice(0, 4));
  const idx = y * 12 + (Number(month.slice(5, 7)) - 1) + delta;
  const ny = Math.floor(idx / 12);
  if (ny < 2000 || ny > 2100) return month;
  return `${ny}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

export function monthLabel(month: string): string {
  return new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));
}

export type MonthDay = {
  date: string;
  /** 1..31 */
  day: number;
  /** ISO weekday 1=Mon..7=Sun */
  weekday: number;
  /** True for Mondays: a new Monday-start week begins here. */
  weekStart: boolean;
  /** `Mon`..`Sun` */
  short: string;
};
const SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Every day of `month` (28-31 entries) with its ISO weekday. */
export function monthDays(month: string): MonthDay[] {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => {
    const ms = Date.UTC(y, m - 1, 1) + i * DAY_MS;
    const dow = new Date(ms).getUTCDay();
    const weekday = dow === 0 ? 7 : dow;
    return { date: new Date(ms).toISOString().slice(0, 10), day: i + 1, weekday, weekStart: weekday === 1, short: SHORT[weekday - 1]! };
  });
}

/** Month as Monday-start weeks of 7 cells (null padding before the 1st and after the last day). */
export function monthWeeks(month: string): (MonthDay | null)[][] {
  const days = monthDays(month);
  const cells: (MonthDay | null)[] = [...Array<null>(days[0]!.weekday - 1).fill(null), ...days];
  while (cells.length % 7 !== 0) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

export type CalendarRequest = { from: string; to: string; halfDayPart: "first" | "second" | null; typeCode: string; typeName: string };

export type DayStatus = { kind: "leave" | "half" | "holiday" | "off" | "none"; label: string; short: string };

/** What a calendar cell shows for one employee on one day. Leave wins over holiday, holiday over weekly off. */
export function dayStatus(
  day: Pick<MonthDay, "date" | "weekday">,
  requests: readonly CalendarRequest[],
  weeklyOffDays: readonly number[],
  holidays: ReadonlyMap<string, string>,
): DayStatus {
  const hits = requests.filter((q) => q.from <= day.date && day.date <= q.to);
  if (hits.length > 0) {
    // Two half-day requests (first + second) can fall on one day: show both, first half first.
    const sorted = [...hits].sort((a, b) => (a.halfDayPart === "second" ? 1 : 0) - (b.halfDayPart === "second" ? 1 : 0));
    const part = (r: CalendarRequest) => (r.halfDayPart ? `${r.typeCode} ${r.halfDayPart === "first" ? "AM" : "PM"}` : r.typeCode);
    const label = (r: CalendarRequest) => (r.halfDayPart ? `${r.typeName}, ${r.halfDayPart} half` : r.typeName);
    const allHalf = sorted.every((r) => r.halfDayPart);
    return { kind: allHalf ? "half" : "leave", label: sorted.map(label).join(" and "), short: sorted.map(part).join(" / ") };
  }
  const h = holidays.get(day.date);
  if (h) return { kind: "holiday", label: `Holiday: ${h}`, short: "H" };
  if (weeklyOffDays.includes(day.weekday)) return { kind: "off", label: "Weekly off day", short: "" };
  return { kind: "none", label: "", short: "" };
}

/** Echoes of the apply form, bounded; the service validates everything again. */
export function parseApplyForm(get: (key: string) => string): {
  values: Record<string, string>;
  input: { employeeId?: string; leaveTypeId: string; fromDate: string; toDate: string; halfDayPart?: string; reason?: string };
} {
  const values = {
    employeeId: get("employeeId").trim().slice(0, 64),
    leaveTypeId: get("leaveTypeId").trim().slice(0, 64),
    fromDate: get("fromDate").trim().slice(0, 10),
    toDate: get("toDate").trim().slice(0, 10),
    halfDayPart: get("halfDayPart").trim().slice(0, 8),
    reason: get("reason").slice(0, 600),
  };
  const input: ReturnType<typeof parseApplyForm>["input"] = {
    leaveTypeId: values.leaveTypeId,
    fromDate: values.fromDate,
    toDate: values.toDate || values.fromDate,
  };
  if (values.employeeId) input.employeeId = values.employeeId;
  if (values.halfDayPart) input.halfDayPart = values.halfDayPart;
  if (values.reason.trim()) input.reason = values.reason;
  return { values, input };
}

/** Balance remaining for the chosen type after this request; null when there is no balance row to compare. */
export function balanceAfter(available: number | null, days: number, unlimited: boolean): { value: number; ok: boolean } | null {
  if (available === null) return null;
  const value = available - days;
  return { value, ok: unlimited || value >= 0 };
}
