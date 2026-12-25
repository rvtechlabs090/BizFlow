import { describe, expect, it } from "vitest";
import { leaveTypeCreateSchema, leaveTypePatchSchema, policyInputSchema, settingsSchema } from "./leaveSchemas";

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
