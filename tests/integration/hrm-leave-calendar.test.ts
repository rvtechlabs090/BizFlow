import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import type { RequestContext } from "@/modules/core/tenancy/context";
import { leaveRequests } from "@/modules/hrm/db/schema";
import * as hrm from "@/modules/hrm";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";
import { ctxFor, provisionWithOwner } from "./helpers/ctx";
import { newId } from "@/lib/ids";
import { branches } from "@/modules/core/db/schema";
import { ctxWithHrm, mkDepartment, mkEmployee } from "./helpers/hrmFixtures";
import { mkHoliday, mkLeaveTypes, today } from "./helpers/leaveFixtures";

let t: TestDatabase;
const db = () => t.appDb;

describe("listLeaveCalendar and previewLeaveDays", () => {
  let tenantId: string;
  let types: Awaited<ReturnType<typeof mkLeaveTypes>>;
  let sales: string, ops: string;
  let anna: string, ben: string, cara: string;
  let hr: RequestContext;
  let manager: RequestContext;
  let own: RequestContext;
  let other: { tenantId: string; hr: RequestContext };

  const entries = async (...a: Parameters<typeof hrm.listLeaveCalendar>) => (await hrm.listLeaveCalendar(...a)).entries;
  const insert = (
    tid: string,
    employeeId: string,
    typeId: string,
    fromDate: string,
    toDate: string,
    over: Partial<typeof leaveRequests.$inferInsert> = {},
  ) =>
    asTenant(t.migratorDb, tid, (tx) =>
      tx.insert(leaveRequests).values({ tenantId: tid, employeeId, leaveTypeId: typeId, fromDate, toDate, days: "1.0", status: "approved", ...over }),
    );

  beforeAll(async () => {
    t = await createTestDatabase();
    await seedCatalogs(t.migratorDb);
    const a = await provisionWithOwner(t, "Acme", "starter");
    tenantId = a.tenantId;
    types = await mkLeaveTypes(await ctxFor(t, a.ownerUserId, tenantId), db());
    sales = await mkDepartment(t, tenantId);
    ops = await mkDepartment(t, tenantId);
    anna = await mkEmployee(t, tenantId, { departmentId: sales, firstName: "Anna", fullName: "Anna A" });
    ben = await mkEmployee(t, tenantId, { departmentId: sales, firstName: "Ben", fullName: "Ben B" });
    cara = await mkEmployee(t, tenantId, { departmentId: ops, firstName: "Cara", fullName: "Cara C" });
    hr = await ctxWithHrm(t, tenantId, { "hrm.leave.read": "all", "hrm.leave.apply": "all" });
    manager = await ctxWithHrm(t, tenantId, { "hrm.leave.read": "department" }, { departmentIds: [sales] });
    own = await ctxWithHrm(t, tenantId, { "hrm.leave.read": "own", "hrm.leave.apply": "all" }, { employeeId: ben });

    await insert(tenantId, anna, types.annual.id, "2031-03-10", "2031-03-12", { days: "3.0", reason: "SECRET family matter", decisionNote: "SECRET note" });
    await insert(tenantId, ben, types.annual.id, "2031-03-14", "2031-03-14", { days: "0.5", halfDayPart: "second" });
    await insert(tenantId, cara, types.noHalf.id, "2031-03-20", "2031-03-21", { days: "2.0" });
    // month boundaries: starts in Feb, ends in Mar; starts in Mar, ends in Apr; fully outside
    await insert(tenantId, anna, types.noHalf.id, "2031-02-27", "2031-03-02", { days: "2.0" });
    await insert(tenantId, anna, types.noHalf.id, "2031-03-31", "2031-04-02", { days: "3.0" });
    await insert(tenantId, anna, types.noHalf.id, "2031-02-03", "2031-02-04", { days: "2.0" });
    await insert(tenantId, anna, types.noHalf.id, "2031-04-07", "2031-04-08", { days: "2.0" });
    // not approved: never shown
    for (const status of ["pending", "rejected", "cancelled"] as const) {
      await insert(tenantId, ben, types.noHalf.id, "2031-03-24", "2031-03-24", { status });
    }

    const b = await provisionWithOwner(t, "Beta", "starter");
    const bEmp = await mkEmployee(t, b.tenantId, { fullName: "Zed Z" });
    const bType = await mkLeaveTypes(await ctxFor(t, b.ownerUserId, b.tenantId), db());
    await insert(b.tenantId, bEmp, bType.annual.id, "2031-03-10", "2031-03-10");
    other = { tenantId: b.tenantId, hr: await ctxWithHrm(t, b.tenantId, { "hrm.leave.read": "all" }) };
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("HR (all scope) sees every approved request overlapping the month, grouped by employee, never other statuses", async () => {
    const cal = await entries(hr, { month: "2031-03" }, db());
    expect(cal.map((e) => e.name)).toEqual(["Anna A", "Ben B", "Cara C"]);
    const a = cal.find((e) => e.employeeId === anna)!;
    expect(a.requests.map((r) => [r.from, r.to])).toEqual([
      ["2031-02-27", "2031-03-02"],
      ["2031-03-10", "2031-03-12"],
      ["2031-03-31", "2031-04-02"],
    ]);
    const b = cal.find((e) => e.employeeId === ben)!;
    expect(b.requests).toEqual([{ from: "2031-03-14", to: "2031-03-14", days: 0.5, halfDayPart: "second", typeCode: "ANN", typeName: "Annual" }]);
  });

  it("month boundaries: February and April pick up the spanning requests only", async () => {
    const feb = await entries(hr, { month: "2031-02" }, db());
    expect(feb.flatMap((e) => e.requests.map((r) => r.from))).toEqual(["2031-02-03", "2031-02-27"]);
    const apr = await entries(hr, { month: "2031-04" }, db());
    expect(apr.flatMap((e) => e.requests.map((r) => r.from))).toEqual(["2031-03-31", "2031-04-07"]);
    expect(await entries(hr, { month: "2031-05" }, db())).toEqual([]);
  });

  it("a department manager sees only their department", async () => {
    const cal = await entries(manager, { month: "2031-03" }, db());
    expect(cal.map((e) => e.name)).toEqual(["Anna A", "Ben B"]);
  });

  it("an own-scope employee sees only themself", async () => {
    const cal = await entries(own, { month: "2031-03" }, db());
    expect(cal.map((e) => e.employeeId)).toEqual([ben]);
  });

  it("another tenant never appears, and sees only its own", async () => {
    const mine = await entries(hr, { month: "2031-03" }, db());
    expect(JSON.stringify(mine)).not.toContain("Zed");
    const theirs = await entries(other.hr, { month: "2031-03" }, db());
    expect(theirs.map((e) => e.name)).toEqual(["Zed Z"]);
  });

  it("never leaks a reason, a decision note or a sensitive field", async () => {
    const json = JSON.stringify(await hrm.listLeaveCalendar(hr, { month: "2031-03" }, db()));
    expect(json).not.toContain("SECRET");
    expect(json).not.toMatch(/reason|decisionNote|nic|dob|bank/i);
  });

  it("shows both halves when an employee has a first-half and a second-half request on one day", async () => {
    const d = await mkEmployee(t, tenantId, { departmentId: ops, fullName: "Dee D" });
    await insert(tenantId, d, types.annual.id, "2031-06-03", "2031-06-03", { days: "0.5", halfDayPart: "first" });
    await insert(tenantId, d, types.annual.id, "2031-06-03", "2031-06-03", { days: "0.5", halfDayPart: "second" });
    const [e] = await entries(hr, { month: "2031-06" }, db());
    expect(e!.name).toBe("Dee D");
    expect(e!.requests.map((r) => r.halfDayPart).sort()).toEqual(["first", "second"]);
  });

  it("branch scope shows only people in the caller's branch", async () => {
    const branch = newId();
    await asTenant(t.migratorDb, tenantId, (tx) => tx.insert(branches).values({ id: branch, tenantId, name: "Kandy" }));
    const inB = await mkEmployee(t, tenantId, { departmentId: ops, branchId: branch, fullName: "Bea B" });
    await insert(tenantId, inB, types.annual.id, "2031-07-07", "2031-07-07");
    await insert(tenantId, cara, types.annual.id, "2031-07-08", "2031-07-08");
    const viewer = await ctxWithHrm(t, tenantId, { "hrm.leave.read": "branch" }, { branchIds: [branch] });
    expect((await entries(viewer, { month: "2031-07" }, db())).map((e) => e.name)).toEqual(["Bea B"]);
    const noBranch = await ctxWithHrm(t, tenantId, { "hrm.leave.read": "branch" });
    expect(await entries(noBranch, { month: "2031-07" }, db())).toEqual([]);
  });

  it("caps the result and says so; exactly at the cap is not truncated", async () => {
    const full = await hrm.listLeaveCalendar(hr, { month: "2031-03" }, db());
    expect(full.truncated).toBe(false);
    const total = full.entries.reduce((n, e) => n + e.requests.length, 0);
    const exact = await hrm.listLeaveCalendar(hr, { month: "2031-03" }, db(), total);
    expect(exact.truncated).toBe(false);
    const cut = await hrm.listLeaveCalendar(hr, { month: "2031-03" }, db(), total - 1);
    expect(cut.truncated).toBe(true);
    expect(cut.entries.reduce((n, e) => n + e.requests.length, 0)).toBe(total - 1);
  });

  it("needs hrm.leave.read and a valid month", async () => {
    const applyOnly = await ctxWithHrm(t, tenantId, { "hrm.leave.apply": "all" }, { employeeId: ben });
    expect(await rejection(hrm.listLeaveCalendar(applyOnly, { month: "2031-03" }, db()))).toBeInstanceOf(ForbiddenError);
    for (const month of ["2031-13", "2031-3", "x", "", "2031-03-01", 5]) {
      expect(await rejection(hrm.listLeaveCalendar(hr, { month }, db()))).toBeInstanceOf(ValidationError);
    }
    expect(await rejection(hrm.listLeaveCalendar(hr, { month: "1999-12" }, db()))).toBeInstanceOf(ValidationError);
  });

  it("listMonthNonWorkingDays returns weekly-off days and the month's holidays to anyone with leave.read", async () => {
    await mkHoliday(t, tenantId, "2031-03-25", "March holiday");
    const r = await hrm.listMonthNonWorkingDays(own, { month: "2031-03" }, db());
    expect(r.weeklyOffDays).toEqual([6, 7]);
    expect(r.holidays.map((h) => h.date)).toContain("2031-03-25");
    expect((await hrm.listMonthNonWorkingDays(own, { month: "2031-04" }, db())).holidays).toEqual([]);
  });

  it("currentLeaveDate is today in the tenant timezone and needs a leave permission", async () => {
    expect(await hrm.currentLeaveDate(own, db())).toBe(today());
    const none = await ctxWithHrm(t, tenantId, { "hrm.holiday.read": "all" });
    expect(await rejection(hrm.currentLeaveDate(none, db()))).toBeInstanceOf(ForbiddenError);
  });

  it("currentLeaveMonth is today's month in the tenant timezone", async () => {
    expect(await hrm.currentLeaveMonth(own, db())).toBe(today().slice(0, 7));
  });

  it("previewLeaveDays counts working days and names weekly-off days and holidays", async () => {
    await mkHoliday(t, tenantId, "2031-03-12", "Test holiday");
    // 2031-03-10 is a Monday; Sat 15 and Sun 16 are off.
    const p = await hrm.previewLeaveDays(hr, { from: "2031-03-10", to: "2031-03-16" }, db());
    expect(p.days).toBe(4);
    expect(p.nonWorkingReasons).toEqual([
      { date: "2031-03-12", reason: "Test holiday" },
      { date: "2031-03-15", reason: "Weekly off day" },
      { date: "2031-03-16", reason: "Weekly off day" },
    ]);
    expect(p.warnings).toContain("Leave cannot end more than 366 days ahead.");
    expect((await hrm.previewLeaveDays(hr, { from: "2031-03-10", to: "2031-03-10", half: true }, db())).days).toBe(0.5);
    // across a year boundary: counted, with a warning; a past start warns only without manage
    const across = await hrm.previewLeaveDays(hr, { from: "2031-12-29", to: "2032-01-02" }, db());
    expect(across.days).toBe(5);
    expect(across.warnings.some((w) => w.includes("two calendar years"))).toBe(true);
    const staff = await ctxWithHrm(t, tenantId, { "hrm.leave.apply": "all" }, { employeeId: ben });
    expect((await hrm.previewLeaveDays(staff, { from: "2020-01-06", to: "2020-01-06" }, db())).warnings).toContain("Leave cannot start in the past.");
    const manager2 = await ctxWithHrm(t, tenantId, { "hrm.leave.manage": "all" });
    expect((await hrm.previewLeaveDays(manager2, { from: "2020-01-06", to: "2020-01-06" }, db())).warnings).toEqual([]);
    const noPerm = await ctxWithHrm(t, tenantId, { "hrm.leave.read": "all" });
    expect(await rejection(hrm.previewLeaveDays(noPerm, { from: "2031-03-10", to: "2031-03-10" }, db()))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(hrm.previewLeaveDays(hr, { from: "2031-03-11", to: "2031-03-10" }, db()))).toBeInstanceOf(ValidationError);
  });
});
