import { describe, expect, it } from "vitest";
import { ValidationError } from "@/lib/errors";
import { holidayCreateSchema, holidayPatchSchema, holidayTypes } from "../validation/holidaySchemas";
import { countWorkingDays, isoWeekday, isWorkingDay, parseIsoDate } from "./workingDays";

const none = new Set<string>();
const off = [6, 7];

describe("parseIsoDate / isoWeekday", () => {
  it("maps weekdays Mon=1..Sun=7 independent of the server zone", () => {
    expect(isoWeekday("2026-12-21")).toBe(1); // Monday
    expect(isoWeekday("2026-12-26")).toBe(6);
    expect(isoWeekday("2026-12-27")).toBe(7);
  });
  it("rejects impossible and malformed dates", () => {
    for (const d of ["2026-02-30", "2026-13-01", "2026-1-01", "20260101", "2027-02-29", "abc", "2026-00-10"]) {
      expect(() => parseIsoDate(d)).toThrow(ValidationError);
    }
    expect(() => parseIsoDate("2028-02-29")).not.toThrow();
  });
});

describe("isWorkingDay", () => {
  it("is false on weekly-off days and holidays", () => {
    expect(isWorkingDay("2026-12-21", off, none)).toBe(true);
    expect(isWorkingDay("2026-12-26", off, none)).toBe(false);
    expect(isWorkingDay("2026-12-21", off, new Set(["2026-12-21"]))).toBe(false);
  });
});

describe("countWorkingDays", () => {
  it("counts Mon..Sun as 5", () => {
    expect(countWorkingDays({ from: "2026-12-21", to: "2026-12-27" }, off, none)).toBe(5);
  });
  it("subtracts a weekday holiday", () => {
    expect(countWorkingDays({ from: "2026-12-21", to: "2026-12-27" }, off, new Set(["2026-12-23"]))).toBe(4);
  });
  it("does not double-subtract a holiday on a weekend", () => {
    expect(countWorkingDays({ from: "2026-12-21", to: "2026-12-27" }, off, new Set(["2026-12-26"]))).toBe(5);
  });
  it("counts Saturdays when only Sunday is off", () => {
    expect(countWorkingDays({ from: "2026-12-21", to: "2026-12-27" }, [7], none)).toBe(6);
  });
  it("counts single day, half day and weekend day", () => {
    expect(countWorkingDays({ from: "2026-12-21", to: "2026-12-21" }, off, none)).toBe(1);
    expect(countWorkingDays({ from: "2026-12-21", to: "2026-12-21" }, off, none, true)).toBe(0.5);
    expect(countWorkingDays({ from: "2026-12-26", to: "2026-12-26" }, off, none)).toBe(0);
    expect(countWorkingDays({ from: "2026-12-26", to: "2026-12-26" }, off, none, true)).toBe(0);
    expect(countWorkingDays({ from: "2026-12-21", to: "2026-12-21" }, off, new Set(["2026-12-21"]), true)).toBe(0);
  });
  it("rejects a half day over several days", () => {
    expect(() => countWorkingDays({ from: "2026-12-21", to: "2026-12-22" }, off, none, true)).toThrow(ValidationError);
  });
  it("counts a leap day", () => {
    expect(countWorkingDays({ from: "2028-02-28", to: "2028-03-01" }, off, none)).toBe(3); // Mon Tue Wed
    expect(countWorkingDays({ from: "2028-02-29", to: "2028-02-29" }, off, none)).toBe(1);
  });
  it("counts across the year boundary", () => {
    expect(countWorkingDays({ from: "2026-12-31", to: "2027-01-01" }, off, none)).toBe(2); // Thu Fri
  });
  it("rejects inverted and over-long ranges", () => {
    expect(() => countWorkingDays({ from: "2026-12-22", to: "2026-12-21" }, off, none)).toThrow(ValidationError);
    expect(() => countWorkingDays({ from: "2026-01-01", to: "2027-03-01" }, off, none)).toThrow(ValidationError);
    expect(countWorkingDays({ from: "2026-01-01", to: "2026-12-31" }, off, none)).toBeGreaterThan(200);
  });
  it("rejects impossible dates", () => {
    expect(() => countWorkingDays({ from: "2026-02-30", to: "2026-03-02" }, off, none)).toThrow(ValidationError);
  });
  it("accepts exactly 400 days and rejects 401", () => {
    expect(countWorkingDays({ from: "2026-01-01", to: "2027-02-04" }, [], none)).toBe(400);
    expect(() => countWorkingDays({ from: "2026-01-01", to: "2027-02-05" }, [], none)).toThrow(ValidationError);
  });
  it("handles degenerate weekly-off lists", () => {
    expect(countWorkingDays({ from: "2026-12-21", to: "2026-12-27" }, [1, 2, 3, 4, 5, 6, 7], none)).toBe(0);
    expect(countWorkingDays({ from: "2026-12-21", to: "2026-12-27" }, [], none)).toBe(7);
    expect(countWorkingDays({ from: "2026-12-21", to: "2026-12-27" }, [7, 6, 6, 7], none)).toBe(5);
  });
  it("treats a weekly-off holiday as off in isWorkingDay", () => {
    expect(isWorkingDay("2026-12-26", off, new Set(["2026-12-26"]))).toBe(false);
  });
});

describe("holiday schemas", () => {
  it("has the same types as the UI options", async () => {
    const { HOLIDAY_TYPE_OPTIONS } = await import("../../../app/(app)/holidays/holidayTypes");
    expect(HOLIDAY_TYPE_OPTIONS.map((o) => o.value)).toEqual([...holidayTypes]);
  });
  it("bounds the year to 2000..2100", () => {
    const ok = { date: "2026-01-01", name: "X", type: "public" };
    expect(holidayCreateSchema.safeParse(ok).success).toBe(true);
    expect(holidayCreateSchema.safeParse({ ...ok, date: "1999-12-31" }).success).toBe(false);
    expect(holidayCreateSchema.safeParse({ ...ok, date: "2101-01-01" }).success).toBe(false);
  });
  it("rejects a patch with only undefined values", () => {
    expect(holidayPatchSchema.safeParse({ name: undefined }).success).toBe(false);
    expect(holidayPatchSchema.safeParse({}).success).toBe(false);
    expect(holidayPatchSchema.safeParse({ name: "Y" }).success).toBe(true);
  });
});
