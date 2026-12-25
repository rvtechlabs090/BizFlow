import { describe, expect, it } from "vitest";
import {
  balanceAdjustSchema,
  leaveApplySchema,
  leaveDecisionSchema,
  leaveTypeCreateSchema,
  leaveTypePatchSchema,
  policyInputSchema,
  settingsSchema,
} from "./leaveSchemas";

describe("leave schemas", () => {
  it("uppercases the code and applies defaults", () => {
    const r = leaveTypeCreateSchema.parse({ name: " Annual ", code: "annual" });
    expect(r).toMatchObject({ name: "Annual", code: "ANNUAL", paid: true, annualDays: 0, accrualMethod: "annual", sortOrder: 0 });
  });
  it("rejects bad codes and non half-day increments", () => {
    expect(leaveTypeCreateSchema.safeParse({ name: "x", code: "a-b" }).success).toBe(false);
    expect(leaveTypeCreateSchema.safeParse({ name: "x", code: "A".repeat(21) }).success).toBe(false);
    expect(leaveTypeCreateSchema.safeParse({ name: "x", code: "A", annualDays: 1.3 }).success).toBe(false);
    expect(leaveTypeCreateSchema.safeParse({ name: "x", code: "A", annualDays: 1.5 }).success).toBe(true);
    expect(leaveTypeCreateSchema.safeParse({ name: "x", code: "A", carryForwardMax: -1 }).success).toBe(false);
    expect(leaveTypeCreateSchema.safeParse({ name: "x", code: "A", annualDays: 366 }).success).toBe(false);
  });
  it("patch cannot carry a code and must not be empty", () => {
    expect(leaveTypePatchSchema.safeParse({ code: "X" }).success).toBe(false);
    expect(leaveTypePatchSchema.safeParse({}).success).toBe(false);
    expect(leaveTypePatchSchema.safeParse({ annualDays: 2 }).success).toBe(true);
  });
  it("validates policies", () => {
    expect(policyInputSchema.safeParse({ employmentType: null, minTenureMonths: 12, days: 14 }).success).toBe(true);
    expect(policyInputSchema.safeParse({ employmentType: "nope", minTenureMonths: 0, days: 1 }).success).toBe(false);
    expect(policyInputSchema.safeParse({ employmentType: null, minTenureMonths: 1.5, days: 1 }).success).toBe(false);
  });
  it("collapses and sorts weekly off days; rejects out-of-range", () => {
    expect(settingsSchema.parse({ weeklyOffDays: [7, 6, 7] }).weeklyOffDays).toEqual([6, 7]);
    expect(settingsSchema.safeParse({ weeklyOffDays: [0] }).success).toBe(false);
    expect(settingsSchema.safeParse({ weeklyOffDays: [8] }).success).toBe(false);
  });
  it("rejects all seven days off but allows none or six", () => {
    expect(settingsSchema.safeParse({ weeklyOffDays: [1, 2, 3, 4, 5, 6, 7] }).success).toBe(false);
    expect(settingsSchema.safeParse({ weeklyOffDays: [1, 2, 3, 4, 5, 6, 6, 6] }).success).toBe(true);
    expect(settingsSchema.safeParse({ weeklyOffDays: [] }).success).toBe(true);
  });
});

// --- Leave requests (Phase 2B Task 5) ---
describe("leave request schemas", () => {
  it("apply: order of dates, half day on one day only, reason length, strict keys", () => {
    const base = { leaveTypeId: "x", fromDate: "2027-01-04", toDate: "2027-01-05" };
    expect(leaveApplySchema.safeParse(base).success).toBe(true);
    expect(leaveApplySchema.safeParse({ ...base, toDate: "2027-01-03" }).success).toBe(false);
    expect(leaveApplySchema.safeParse({ ...base, halfDayPart: "first" }).success).toBe(false);
    expect(leaveApplySchema.safeParse({ ...base, toDate: base.fromDate, halfDayPart: "second" }).success).toBe(true);
    expect(leaveApplySchema.safeParse({ ...base, toDate: base.fromDate, halfDayPart: "middle" }).success).toBe(false);
    expect(leaveApplySchema.safeParse({ ...base, reason: "x".repeat(501) }).success).toBe(false);
    expect(leaveApplySchema.parse({ ...base, reason: "   " }).reason).toBeUndefined();
    expect(leaveApplySchema.safeParse({ ...base, fromDate: "4/1/2027" }).success).toBe(false);
    expect(leaveApplySchema.safeParse({ ...base, status: "approved" }).success).toBe(false);
  });
  it("adjustment: non-zero half-day steps and a required note", () => {
    expect(balanceAdjustSchema.safeParse({ year: 2027, delta: -1.5, note: "Fix" }).success).toBe(true);
    expect(balanceAdjustSchema.safeParse({ year: 2027, delta: 0, note: "Fix" }).success).toBe(false);
    expect(balanceAdjustSchema.safeParse({ year: 2027, delta: 0.25, note: "Fix" }).success).toBe(false);
    expect(balanceAdjustSchema.safeParse({ year: 2027, delta: 1, note: " " }).success).toBe(false);
    expect(balanceAdjustSchema.safeParse({ year: 1999, delta: 1, note: "Fix" }).success).toBe(false);
  });
});

describe("leaveDecisionSchema", () => {
  it("approve needs no note", () => {
    expect(leaveDecisionSchema.safeParse({ decision: "approve" }).success).toBe(true);
  });
  it("reject needs a trimmed note of at least 3 characters, reported on note", () => {
    for (const note of [undefined, "", "  ", "ab", "  ab  "]) {
      const r = leaveDecisionSchema.safeParse({ decision: "reject", note });
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.issues[0]!.path).toEqual(["note"]);
    }
    expect(leaveDecisionSchema.safeParse({ decision: "reject", note: " abc " }).success).toBe(true);
  });
});
