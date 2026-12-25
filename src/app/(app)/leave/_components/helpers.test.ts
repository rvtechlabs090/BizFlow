import { describe, expect, it } from "vitest";
import {
  balanceAfter,
  dayStatus,
  formatDays,
  formatIsoDate,
  formatRange,
  monthDays,
  monthLabel,
  monthWeeks,
  parseApplyForm,
  parseLeaveQuery,
  parseMonth,
  shiftMonth,
  type CalendarRequest,
} from "./helpers";

describe("monthDays", () => {
  it.each([
    ["2031-02", 28],
    ["2032-02", 29],
    ["2031-04", 30],
    ["2031-03", 31],
  ])("%s has %i days", (m, n) => {
    const d = monthDays(m);
    expect(d).toHaveLength(n);
    expect(d[0]!.date).toBe(`${m}-01`);
    expect(d.at(-1)!.day).toBe(n);
  });
  it("uses ISO weekdays and flags Mondays as week starts", () => {
    const d = monthDays("2031-03"); // 1 Mar 2031 is a Saturday
    expect(d[0]).toMatchObject({ weekday: 6, short: "Sat", weekStart: false });
    expect(d[1]).toMatchObject({ weekday: 7, short: "Sun" });
    expect(d[2]).toMatchObject({ weekday: 1, weekStart: true, date: "2031-03-03" });
  });
});

describe("monthWeeks", () => {
  it("builds Monday-start weeks padded with nulls", () => {
    const w = monthWeeks("2031-03");
    expect(w.every((r) => r.length === 7)).toBe(true);
    expect(w[0]!.slice(0, 5)).toEqual([null, null, null, null, null]);
    expect(w[0]![5]!.date).toBe("2031-03-01");
    expect(w.at(-1)!.filter(Boolean).at(-1)!.date).toBe("2031-03-31");
  });
  it("a 28-day month starting on Monday is exactly four full weeks", () => {
    const w = monthWeeks("2027-02"); // 1 Feb 2027 is a Monday
    expect(w).toHaveLength(4);
    expect(w.flat().every(Boolean)).toBe(true);
  });
});

describe("month parsing", () => {
  it("accepts valid months and falls back otherwise", () => {
    expect(parseMonth("2031-03", "2030-01")).toBe("2031-03");
    for (const bad of ["2031-13", "2031-3", "1999-12", "2101-01", "x", "", undefined]) expect(parseMonth(bad, "2030-01")).toBe("2030-01");
    expect(parseMonth(["2031-05", "2031-06"], "2030-01")).toBe("2031-05");
  });
  it("shifts across year boundaries and stops at the limits", () => {
    expect(shiftMonth("2031-12", 1)).toBe("2032-01");
    expect(shiftMonth("2031-01", -1)).toBe("2030-12");
    expect(shiftMonth("2000-01", -1)).toBe("2000-01");
    expect(shiftMonth("2100-12", 1)).toBe("2100-12");
  });
  it("labels a month", () => expect(monthLabel("2031-03")).toBe("March 2031"));
});

describe("dayStatus", () => {
  const req = (over: Partial<CalendarRequest> = {}): CalendarRequest => ({
    from: "2031-03-10",
    to: "2031-03-12",
    halfDayPart: null,
    typeCode: "ANN",
    typeName: "Annual",
    ...over,
  });
  const holidays = new Map([["2031-03-11", "Bank holiday"], ["2031-03-20", "Poya"]]);
  const day = (date: string, weekday: number) => ({ date, weekday });
  it("leave wins over holiday; holiday over weekly off", () => {
    expect(dayStatus(day("2031-03-11", 2), [req()], [6, 7], holidays)).toMatchObject({ kind: "leave", short: "ANN" });
    expect(dayStatus(day("2031-03-20", 4), [req()], [6, 7], holidays)).toMatchObject({ kind: "holiday", label: "Holiday: Poya" });
    expect(dayStatus(day("2031-03-15", 6), [], [6, 7], holidays)).toMatchObject({ kind: "off" });
    expect(dayStatus(day("2031-03-17", 1), [], [6, 7], holidays).kind).toBe("none");
  });
  it("labels half days with the part", () => {
    const s = dayStatus(day("2031-03-10", 1), [req({ to: "2031-03-10", halfDayPart: "second" })], [], new Map());
    expect(s).toMatchObject({ kind: "half", short: "ANN PM", label: "Annual, second half" });
  });
  it("shows both halves of one day, first half first", () => {
    const first = req({ to: "2031-03-10", halfDayPart: "first" });
    const second = req({ to: "2031-03-10", halfDayPart: "second", typeCode: "CAS", typeName: "Casual" });
    const s = dayStatus(day("2031-03-10", 1), [second, first], [], new Map());
    expect(s).toMatchObject({ kind: "half", short: "ANN AM / CAS PM", label: "Annual, first half and Casual, second half" });
  });
  it("range ends are inclusive", () => {
    expect(dayStatus(day("2031-03-12", 3), [req()], [], new Map()).kind).toBe("leave");
    expect(dayStatus(day("2031-03-13", 4), [req()], [], new Map()).kind).toBe("none");
  });
});

describe("formatting", () => {
  it("formats days", () => {
    expect(formatDays(1)).toBe("1 day");
    expect(formatDays(0.5)).toBe("0.5 day");
    expect(formatDays(2.5)).toBe("2.5 days");
    expect(formatDays(10)).toBe("10 days");
  });
  it("formats ranges through formatDate", () => {
    const d = (iso: string) => formatIsoDate(iso);
    expect(formatRange("2031-03-10", "2031-03-10")).toBe(d("2031-03-10"));
    expect(formatRange("2031-03-10", "2031-03-12")).toBe(`${d("2031-03-10")} to ${d("2031-03-12")}`);
    expect(formatRange("2031-03-10", "2031-03-10", "first")).toBe(`${d("2031-03-10")} (first half)`);
    expect(formatIsoDate("nope")).toBe("Not set");
  });
});

describe("parseLeaveQuery", () => {
  it("bounds the page and ignores unknown statuses", () => {
    expect(parseLeaveQuery({})).toEqual({ page: 1, pageSize: 25 });
    expect(parseLeaveQuery({ page: "0" }).page).toBe(1);
    expect(parseLeaveQuery({ page: "-4" }).page).toBe(1);
    expect(parseLeaveQuery({ page: "99999999" }).page).toBe(10000);
    expect(parseLeaveQuery({ page: "abc" }).page).toBe(1);
    expect(parseLeaveQuery({ status: "approved" }).status).toBe("approved");
    expect(parseLeaveQuery({ status: "nope" }).status).toBeUndefined();
  });
});

describe("parseApplyForm", () => {
  const form = (o: Record<string, string>) => parseApplyForm((k) => o[k] ?? "");
  it("defaults the end date to the start date and drops blanks", () => {
    const { input, values } = form({ leaveTypeId: "t", fromDate: "2031-03-10", reason: "  " });
    expect(input).toEqual({ leaveTypeId: "t", fromDate: "2031-03-10", toDate: "2031-03-10" });
    expect(values.fromDate).toBe("2031-03-10");
  });
  it("passes employee, half day and reason when present and bounds the echo", () => {
    const { input, values } = form({ employeeId: "e", leaveTypeId: "t", fromDate: "2031-03-10", toDate: "2031-03-10", halfDayPart: "first", reason: "x".repeat(900) });
    expect(input).toMatchObject({ employeeId: "e", halfDayPart: "first" });
    expect(values.reason).toHaveLength(600);
  });
});

describe("balanceAfter", () => {
  it("reports the remaining balance and whether it is acceptable", () => {
    expect(balanceAfter(5, 2, false)).toEqual({ value: 3, ok: true });
    expect(balanceAfter(1, 2, false)).toEqual({ value: -1, ok: false });
    expect(balanceAfter(1, 2, true)).toEqual({ value: -1, ok: true });
    expect(balanceAfter(null, 2, false)).toBeNull();
  });
});
