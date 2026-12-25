import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ForbiddenError, NotFoundError, UnauthenticatedError, ValidationError } from "@/lib/errors";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import type { RequestContext } from "@/modules/core/tenancy/context";
import { getReport, REPORT_NAMES, type ReportName } from "@/modules/hrm";
import { leaveBalances, leaveRequests } from "@/modules/hrm/db/schema";
import { respondWithReport } from "@/app/api/hrm/_lib/reportResponse";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";
import { ctxFor, provisionWithOwner } from "./helpers/ctx";
import { ctxWithHrm, mkDepartment, mkEmployee } from "./helpers/hrmFixtures";
import { addDays, mkLeaveTypes, today } from "./helpers/leaveFixtures";
import { addMember } from "./helpers/membersFixture";
import { eq } from "drizzle-orm";
import { memberships } from "@/modules/core/db/schema";
import { createLeaveType } from "@/modules/hrm";
import { departments } from "@/modules/hrm/db/schema";

let t: TestDatabase;
const db = () => t.appDb;

const EXPECTED_COLUMNS: Record<ReportName, string[]> = {
  headcount: ["department", "employmentType", "status", "count"],
  joiners_leavers: ["type", "date", "employeeNo", "employeeName", "department"],
  leave_summary: ["department", "leaveType", "taken", "pending"],
  leave_balances: ["employeeNo", "employeeName", "department", "leaveType", "entitled", "carried", "adjusted", "taken", "pending", "available"],
  probation_due: ["employeeNo", "employeeName", "department", "joinedOn", "probationEndsOn", "overdue"],
  birthdays: ["dayOfMonth", "employeeNo", "employeeName", "department"],
};

describe("hrm reports", () => {
  let tenantId: string;
  let otherTenantId: string;
  let eng: string;
  let sales: string;
  let hr: RequestContext;
  let manager: RequestContext;
  let employee: RequestContext;
  let e: Record<string, string>;
  const todayIso = today();

  const names = (r: { rows: Record<string, unknown>[] }, key = "employeeName") => r.rows.map((x) => x[key]);

  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 6 });
    await seedCatalogs(t.migratorDb);
    const a = await provisionWithOwner(t, "Acme", "starter");
    const b = await provisionWithOwner(t, "Other", "starter");
    tenantId = a.tenantId;
    otherTenantId = b.tenantId;
    const owner = await ctxFor(t, a.ownerUserId, tenantId);
    const types = await mkLeaveTypes(owner, db());
    eng = await mkDepartment(t, tenantId, { name: "Engineering" });
    sales = await mkDepartment(t, tenantId, { name: "Sales" });
    const mk = (key: string, over: Parameters<typeof mkEmployee>[2]) => mkEmployee(t, tenantId, { employeeNo: key, ...over });
    e = {
      e1: await mk("E1", { fullName: "Eng Permanent", departmentId: eng, dob: "1990-05-17", nic: "900000001V", bankName: "Bank X", probationEndsOn: addDays(todayIso, 40) }),
      e2: await mk("E2", { fullName: "Eng Contract", departmentId: eng, employmentType: "contract", dob: "1985-05-03", probationEndsOn: addDays(todayIso, 10) }),
      e3: await mk("E3", { fullName: "Sales Permanent", departmentId: sales, dob: "1992-06-01", probationEndsOn: addDays(todayIso, 5), confirmedOn: todayIso }),
      e4: await mk("E4", { fullName: "Sales Resigned", departmentId: sales, joinedOn: "2024-01-01", status: "resigned", leftOn: "2026-06-30", dob: "1980-05-09" }),
      e5: await mk("E5", { fullName: "=cmd|' /C calc'!A0", departmentId: eng, joinedOn: "2026-03-01", probationEndsOn: addDays(todayIso, 100) }),
      e6: await mk("E6", { fullName: "No Department", probationEndsOn: addDays(todayIso, -5) }),
    };
    await mkEmployee(t, otherTenantId, { employeeNo: "X1", fullName: "Zed Other", dob: "1990-05-20" });

    const bal = (employeeId: string, leaveTypeId: string, v: { entitled: number; taken: number; adjusted: number; carried: number }) =>
      asTenant(t.migratorDb, tenantId, (tx) =>
        tx.insert(leaveBalances).values({ tenantId, employeeId, leaveTypeId, year: 2026, entitled: String(v.entitled), taken: String(v.taken), adjusted: String(v.adjusted), carried: String(v.carried) }),
      );
    await bal(e.e1!, types.annual.id, { entitled: 5, taken: 2, adjusted: 1, carried: 1 });
    await bal(e.e3!, types.annual.id, { entitled: 5, taken: 0, adjusted: 0, carried: 0 });
    const req = (employeeId: string, leaveTypeId: string, fromDate: string, days: number, status: "approved" | "pending" | "rejected") =>
      asTenant(t.migratorDb, tenantId, (tx) =>
        tx.insert(leaveRequests).values({ tenantId, employeeId, leaveTypeId, fromDate, toDate: fromDate, days: String(days), status }),
      );
    await req(e.e1!, types.annual.id, "2026-03-02", 2, "approved");
    await req(e.e1!, types.annual.id, "2026-04-06", 1, "pending");
    await req(e.e1!, types.annual.id, "2026-05-04", 1, "rejected");
    await req(e.e3!, types.noHalf.id, "2026-03-02", 3, "approved");
    await req(e.e1!, types.annual.id, "2025-03-03", 4, "approved");

    hr = await ctxWithHrm(t, tenantId, ["hrm.report.read", "hrm.employee.sensitive.read"]);
    manager = await ctxWithHrm(t, tenantId, { "hrm.report.read": "department", "hrm.employee.sensitive.read": "all" }, { departmentIds: [eng] });
    employee = await ctxWithHrm(t, tenantId, { "hrm.leave.apply": "all", "hrm.leave.read": "own" }, { employeeId: e.e1! });
  });
  afterAll(async () => {
    await t?.drop();
  });

  describe("headcount", () => {
    it("counts employed people by department, employment type and status as of a date", async () => {
      const r = await getReport(hr, "headcount", { asOf: "2026-12-31" }, db());
      expect(r.rows).toEqual([
        { department: "Engineering", employmentType: "contract", status: "active", count: 1 },
        { department: "Engineering", employmentType: "permanent", status: "active", count: 2 },
        { department: "Sales", employmentType: "permanent", status: "active", count: 1 },
        { department: "Unassigned", employmentType: "permanent", status: "active", count: 1 },
      ]);
      expect(r.truncated).toBe(false);
      expect(Number.isNaN(Date.parse(r.generatedAt))).toBe(false);
    });
    it("includes people who had not yet left on an earlier date and excludes later joiners", async () => {
      const r = await getReport(hr, "headcount", { asOf: "2026-02-01" }, db());
      const sum = (rows: Record<string, unknown>[]) => rows.reduce((n, x) => n + Number(x.count), 0);
      expect(sum(r.rows)).toBe(5); // e1 e2 e3 e4 e6; e5 joins in March
      expect(r.rows.find((x) => x.department === "Sales")).toMatchObject({ status: "active", count: 2 });
    });
    it("filters by department", async () => {
      const r = await getReport(hr, "headcount", { asOf: "2026-12-31", departmentId: sales }, db());
      expect(r.rows).toEqual([{ department: "Sales", employmentType: "permanent", status: "active", count: 1 }]);
    });
  });

  describe("joiners_leavers", () => {
    it("lists joiners and leavers with inclusive boundary dates and no reasons", async () => {
      const on = await getReport(hr, "joiners_leavers", { from: "2026-03-01", to: "2026-03-01" }, db());
      expect(on.rows).toEqual([{ type: "Joined", date: "2026-03-01", employeeNo: "E5", employeeName: "=cmd|' /C calc'!A0", department: "Engineering" }]);
      const after = await getReport(hr, "joiners_leavers", { from: "2026-03-02", to: "2026-06-29" }, db());
      expect(after.rows).toEqual([]);
      const left = await getReport(hr, "joiners_leavers", { from: "2026-06-30", to: "2026-06-30" }, db());
      expect(left.rows).toEqual([{ type: "Left", date: "2026-06-30", employeeNo: "E4", employeeName: "Sales Resigned", department: "Sales" }]);
    });
    it("rejects inverted ranges and ranges over five years", async () => {
      expect(await rejection(getReport(hr, "joiners_leavers", { from: "2026-03-02", to: "2026-03-01" }, db()))).toBeInstanceOf(ValidationError);
      expect(await rejection(getReport(hr, "joiners_leavers", { from: "2019-01-01", to: "2026-01-01" }, db()))).toBeInstanceOf(ValidationError);
      expect(await rejection(getReport(hr, "joiners_leavers", { from: "2000-01-01" }, db()))).toBeInstanceOf(ValidationError);
    });
  });

  describe("second tenant fixtures: statuses, same-named types, half days, real role templates", () => {
    let tid: string;
    let ops: string;
    let other: string;
    let c1: string;
    let c4: string;
    let ownerC: RequestContext;
    let hrC: RequestContext;
    let sick1: string;
    let sick2: string;

    beforeAll(async () => {
      const p = await provisionWithOwner(t, "Beta", "starter");
      tid = p.tenantId;
      ownerC = await ctxFor(t, p.ownerUserId, tid);
      ops = await mkDepartment(t, tid, { name: "Ops" });
      other = await mkDepartment(t, tid, { name: "Other" });
      c1 = await mkEmployee(t, tid, { employeeNo: "C1", fullName: "Ops One", departmentId: ops });
      await mkEmployee(t, tid, { employeeNo: "C2", fullName: "Ops Notice", departmentId: ops, status: "on_notice" });
      const c3 = await mkEmployee(t, tid, { employeeNo: "C3", fullName: "Ops Left", departmentId: ops, status: "resigned", leftOn: "2026-09-30" });
      c4 = await mkEmployee(t, tid, { employeeNo: "C4", fullName: "Other One", departmentId: other });
      await asTenant(t.migratorDb, tid, (tx) => tx.update(departments).set({ headEmployeeId: c1 }).where(eq(departments.id, ops)));
      sick1 = (await createLeaveType(ownerC, { name: "Sick", code: "SICK1", annualDays: 5, halfDayAllowed: true }, db())).id;
      sick2 = (await createLeaveType(ownerC, { name: "Sick", code: "SICK2", annualDays: 5 }, db())).id;
      const req = (employeeId: string, leaveTypeId: string, fromDate: string, days: number, extra: Partial<typeof leaveRequests.$inferInsert> = {}) =>
        asTenant(t.migratorDb, tid, (tx) =>
          tx.insert(leaveRequests).values({ tenantId: tid, employeeId, leaveTypeId, fromDate, toDate: fromDate, days: String(days), status: "approved", ...extra }),
        );
      await req(c1, sick1, "2026-03-02", 0.5, { halfDayPart: "first" });
      await req(c1, sick1, "2026-03-09", 2);
      await req(c1, sick2, "2026-03-10", 1);
      await req(c4, sick2, "2026-03-11", 3);
      void c3;
      hrC = await ctxWithHrm(t, tid, ["hrm.report.read"]);
    });

    it("headcount keeps on_notice, and people who left later count as active on an earlier date", async () => {
      const now = await getReport(hrC, "headcount", { asOf: todayIso }, db());
      expect(now.rows.filter((r) => r.department === "Ops")).toEqual([
        { department: "Ops", employmentType: "permanent", status: "active", count: 1 },
        { department: "Ops", employmentType: "permanent", status: "on_notice", count: 1 },
      ]);
      expect(now.note).toBeUndefined();
      expect(now.columns.find((c) => c.key === "status")!.label).toBe("Status");
      const past = await getReport(hrC, "headcount", { asOf: "2026-06-01" }, db());
      expect(past.rows.find((r) => r.department === "Ops" && r.status === "active")).toMatchObject({ count: 2 });
      expect(past.columns.find((c) => c.key === "status")!.label).toBe("Status (approximate for past dates)");
      expect(past.note).toMatch(/approximate/);
      const csv = await respondWithReport(async () => hrC, "headcount", new URL("http://x/api?format=csv&asOf=2026-06-01"), db());
      expect(await csv.text()).toContain("Status (approximate for past dates)");
    });

    it("leave_summary sums half days and never merges same-named leave types", async () => {
      const r = await getReport(hrC, "leave_summary", { year: 2026 }, db());
      expect(r.rows).toEqual([
        { department: "Ops", leaveType: "Sick", taken: 2.5, pending: 0 },
        { department: "Ops", leaveType: "Sick", taken: 1, pending: 0 },
        { department: "Other", leaveType: "Sick", taken: 3, pending: 0 },
      ]);
      expect(sick1).not.toBe(sick2);
    });

    it("the real department_manager template sees only the department they head", async () => {
      const { userId, membershipId } = await addMember(t, tid, ["department_manager"]);
      await asTenant(t.migratorDb, tid, (tx) => tx.update(memberships).set({ employeeId: c1 }).where(eq(memberships.id, membershipId)));
      const mgr = await ctxFor(t, userId, tid);
      const r = await getReport(mgr, "headcount", { asOf: "2026-12-31" }, db());
      expect(new Set(r.rows.map((x) => x.department))).toEqual(new Set(["Ops"]));
      const sum = await getReport(mgr, "leave_summary", { year: 2026 }, db());
      expect(sum.rows.map((x) => x.department)).toEqual(["Ops", "Ops"]);
      expect(await rejection(getReport(mgr, "birthdays", {}, db()))).toBeInstanceOf(NotFoundError);
    });

    it("the real employee template cannot run reports", async () => {
      const { userId, membershipId } = await addMember(t, tid, ["employee"]);
      await asTenant(t.migratorDb, tid, (tx) => tx.update(memberships).set({ employeeId: c4 }).where(eq(memberships.id, membershipId)));
      const emp = await ctxFor(t, userId, tid);
      expect(await rejection(getReport(emp, "headcount", {}, db()))).toBeInstanceOf(ForbiddenError);
    });
  });

  describe("leave reports", () => {
    it("leave_summary sums approved and pending days per department and type for the year", async () => {
      const r = await getReport(hr, "leave_summary", { year: "2026" }, db());
      expect(r.rows).toEqual([
        { department: "Engineering", leaveType: "Annual", taken: 2, pending: 1 },
        { department: "Sales", leaveType: "Casual", taken: 3, pending: 0 },
      ]);
      const prev = await getReport(hr, "leave_summary", { year: 2025 }, db());
      expect(prev.rows).toEqual([{ department: "Engineering", leaveType: "Annual", taken: 4, pending: 0 }]);
    });
    it("leave_balances shows the balance arithmetic per employee and type", async () => {
      const r = await getReport(hr, "leave_balances", { year: 2026 }, db());
      expect(r.rows).toEqual([
        { employeeNo: "E1", employeeName: "Eng Permanent", department: "Engineering", leaveType: "Annual", entitled: 5, carried: 1, adjusted: 1, taken: 2, pending: 1, available: 4 },
        { employeeNo: "E3", employeeName: "Sales Permanent", department: "Sales", leaveType: "Annual", entitled: 5, carried: 0, adjusted: 0, taken: 0, pending: 0, available: 5 },
      ]);
    });
    it("a department manager sees only their department", async () => {
      const bal = await getReport(manager, "leave_balances", { year: 2026 }, db());
      expect(names(bal)).toEqual(["Eng Permanent"]);
      const sum = await getReport(manager, "leave_summary", { year: 2026 }, db());
      expect(sum.rows.map((x) => x.department)).toEqual(["Engineering"]);
    });
  });

  describe("probation_due", () => {
    it("lists unconfirmed probations ending inside the window, plus overdue ones first and flagged", async () => {
      const def = await getReport(hr, "probation_due", {}, db());
      expect(names(def)).toEqual(["No Department", "Eng Contract"]);
      expect(def.rows.map((r) => r.overdue)).toEqual(["Yes", "No"]);
      expect(names(await getReport(hr, "probation_due", { withinDays: 5 }, db()))).toEqual(["No Department"]); // e3 is confirmed
      expect(names(await getReport(hr, "probation_due", { withinDays: 90 }, db()))).toEqual(["No Department", "Eng Contract", "Eng Permanent"]);
    });
    it("bounds withinDays to 1..90", async () => {
      for (const withinDays of [0, 91, "x", 1.5]) {
        expect(await rejection(getReport(hr, "probation_due", { withinDays }, db()))).toBeInstanceOf(ValidationError);
      }
    });
  });

  describe("birthdays", () => {
    it("shows day of month only, never the year or a full date of birth", async () => {
      const r = await getReport(hr, "birthdays", { month: 5 }, db());
      expect(r.rows).toEqual([
        { dayOfMonth: 3, employeeNo: "E2", employeeName: "Eng Contract", department: "Engineering" },
        { dayOfMonth: 17, employeeNo: "E1", employeeName: "Eng Permanent", department: "Engineering" },
      ]); // E4 (May 9) has left; the other tenant's May 20 never appears
      const text = JSON.stringify(r);
      expect(text).not.toMatch(/1990|1985|1980|dob/i);
    });
    it("is hidden (404) without hrm.employee.sensitive.read, even with report.read at all", async () => {
      const noSens = await ctxWithHrm(t, tenantId, ["hrm.report.read"]);
      expect(await rejection(getReport(noSens, "birthdays", { month: 5 }, db()))).toBeInstanceOf(NotFoundError);
    });
    it("is scoped: a department manager with sensitive.read sees only their department", async () => {
      const r = await getReport(manager, "birthdays", { month: 6 }, db());
      expect(r.rows).toEqual([]); // Sales' June birthday is out of scope
      expect(names(await getReport(manager, "birthdays", { month: 5 }, db()))).toEqual(["Eng Contract", "Eng Permanent"]);
    });
    it("validates the month", async () => {
      expect(await rejection(getReport(hr, "birthdays", { month: 13 }, db()))).toBeInstanceOf(ValidationError);
    });
  });

  describe("scope, permission and tenant isolation", () => {
    it("a department manager's headcount contains only their department", async () => {
      const r = await getReport(manager, "headcount", { asOf: "2026-12-31" }, db());
      expect(new Set(r.rows.map((x) => x.department))).toEqual(new Set(["Engineering"]));
      expect(r.rows.reduce((n, x) => n + Number(x.count), 0)).toBe(3);
      const jl = await getReport(manager, "joiners_leavers", { from: "2022-01-01", to: "2026-12-31" }, db());
      expect(jl.rows.every((x) => x.department === "Engineering")).toBe(true);
      expect(names(jl)).not.toContain("Sales Resigned");
    });
    it("filtering by a department outside the scope yields nothing, never the data", async () => {
      expect((await getReport(manager, "headcount", { asOf: "2026-12-31", departmentId: sales }, db())).rows).toEqual([]);
    });
    it("a manager without a department sees nothing", async () => {
      const lost = await ctxWithHrm(t, tenantId, { "hrm.report.read": "department" }, { departmentIds: [] });
      expect((await getReport(lost, "headcount", {}, db())).rows).toEqual([]);
    });
    it("an employee without hrm.report.read cannot run any report", async () => {
      for (const name of REPORT_NAMES) {
        expect(await rejection(getReport(employee, name, {}, db()))).toBeInstanceOf(ForbiddenError);
      }
    });
    it("never returns another tenant's data", async () => {
      for (const name of REPORT_NAMES) {
        const r = await getReport(hr, name, { month: 5, from: "2022-01-01", to: "2026-12-31", year: 2026 }, db());
        expect(JSON.stringify(r)).not.toContain("Zed Other");
      }
      const other = await ctxWithHrm(t, otherTenantId, ["hrm.report.read", "hrm.employee.sensitive.read"]);
      expect(names(await getReport(other, "birthdays", { month: 5 }, db()))).toEqual(["Test Employee".replace("Test Employee", "Zed Other")]);
      expect(JSON.stringify(await getReport(other, "headcount", { asOf: "2026-12-31" }, db()))).not.toContain("Engineering");
    });
  });

  describe("columns and PII", () => {
    it.each(REPORT_NAMES)("%s has exactly the documented columns and no personal-data column", async (name) => {
      const r = await getReport(hr, name, { month: 5, year: 2026, from: "2022-01-01", to: "2026-12-31", withinDays: 90, asOf: "2026-12-31" }, db());
      expect(r.columns.map((c) => c.key)).toEqual(EXPECTED_COLUMNS[name]);
      for (const c of r.columns) expect(c.key + c.label).not.toMatch(/nic|dob|birth.?date|bank|salary|email|phone|address/i);
      for (const row of r.rows) expect(Object.keys(row).sort()).toEqual([...EXPECTED_COLUMNS[name]].sort());
      expect(JSON.stringify(r)).not.toMatch(/900000001V|Bank X|@x\.test/);
    });
  });

  describe("parameters", () => {
    it("rejects bad years, dates and ids", async () => {
      const bad: [ReportName, Record<string, unknown>][] = [
        ["leave_summary", { year: 1999 }],
        ["leave_balances", { year: 2101 }],
        ["leave_balances", { year: "abc" }],
        ["headcount", { asOf: "2026-02-30" }],
        ["headcount", { asOf: "yesterday" }],
        ["headcount", { departmentId: "not-a-uuid" }],
      ];
      for (const [name, params] of bad) expect(await rejection(getReport(hr, name, params, db()))).toBeInstanceOf(ValidationError);
    });
    it("treats blank values as absent", async () => {
      const r = await getReport(hr, "headcount", { asOf: "", departmentId: "" }, db());
      expect(r.rows.length).toBeGreaterThan(0);
    });
  });

  describe("row cap", () => {
    it("cuts at the cap and flags truncated", async () => {
      const r = await getReport(hr, "headcount", { asOf: "2026-12-31" }, db(), { maxRows: 2 });
      expect(r.rows).toHaveLength(2);
      expect(r.truncated).toBe(true);
      const exact = await getReport(hr, "headcount", { asOf: "2026-12-31" }, db(), { maxRows: 4 });
      expect(exact.rows).toHaveLength(4);
      expect(exact.truncated).toBe(false);
    });
  });

  describe("route response", () => {
    const get = (ctx: RequestContext | "none", name: string, qs = "") =>
      respondWithReport(
        async () => {
          if (ctx === "none") throw new UnauthenticatedError();
          return ctx;
        },
        name,
        new URL(`http://localhost/api/hrm/reports/${name}${qs}`),
        db(),
      );

    it("no session is 401, unknown report 404, missing permission 404, all with safe headers", async () => {
      const none = await get("none", "headcount");
      expect(none.status).toBe(401);
      const unknown = await get(hr, "salaries");
      expect(unknown.status).toBe(404);
      for (const bad of ["..%2Fx", "headcount.csv", "HEADCOUNT", "__proto__", "constructor"]) {
        expect((await get(hr, bad)).status).toBe(404);
      }
      const noPerm = await get(employee, "headcount");
      expect(noPerm.status).toBe(404);
      const noSens = await get(await ctxWithHrm(t, tenantId, ["hrm.report.read"]), "birthdays");
      expect(noSens.status).toBe(404);
      for (const r of [none, unknown, noPerm, noSens]) {
        expect(r.headers.get("x-content-type-options")).toBe("nosniff");
        expect(r.headers.get("cache-control")).toBe("private, no-store");
      }
    });

    it("returns JSON by default", async () => {
      const r = await get(hr, "headcount", "?asOf=2026-12-31");
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toContain("application/json");
      const body = await r.json();
      expect(body.columns.map((c: { key: string }) => c.key)).toEqual(EXPECTED_COLUMNS.headcount);
      expect(body.rows).toHaveLength(4);
    });

    it("returns a CSV attachment with BOM, static filename, nosniff and no-store; injected cells are neutralised", async () => {
      const r = await get(hr, "joiners_leavers", "?format=csv&from=2026-03-01&to=2026-03-01&filename=evil.csv");
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toBe("text/csv; charset=utf-8");
      expect(r.headers.get("content-disposition")).toMatch(/^attachment; filename="joiners_leavers-\d{8}\.csv"$/);
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("cache-control")).toBe("private, no-store");
      expect(r.headers.get("x-report-truncated")).toBe("false");
      const bytes = new Uint8Array(await r.clone().arrayBuffer());
      expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
      expect(text).toBe("\uFEFFEvent,Date,Employee no.,Name,Department\r\nJoined,2026-03-01,E5,'=cmd|' /C calc'!A0,Engineering\r\n");
    });

    it("refuses a CSV export over the row cap with REPORT_TOO_LARGE and no marker row; JSON keeps the flag", async () => {
      const load = async () => hr;
      const csv = await respondWithReport(load, "headcount", new URL("http://x/api?format=csv&asOf=2026-12-31"), db(), { maxRows: 2 });
      expect(csv.status).toBe(400);
      expect(csv.headers.get("content-type")).toContain("application/json");
      const body = await csv.json();
      expect(body.code).toBe("REPORT_TOO_LARGE");
      expect(body.message).toBe("This report has too many rows to export. Narrow the date range or filters.");
      const js = await respondWithReport(load, "headcount", new URL("http://x/api?asOf=2026-12-31"), db(), { maxRows: 2 });
      expect(js.status).toBe(200);
      const j = await js.json();
      expect(j.truncated).toBe(true);
      expect(j.rows).toHaveLength(2);
      const ok = await respondWithReport(load, "headcount", new URL("http://x/api?format=csv&asOf=2026-12-31"), db(), { maxRows: 4 });
      expect(ok.status).toBe(200);
    });

    it("names the CSV with the tenant-local date", async () => {
      const r = await get(hr, "headcount", "?format=csv");
      expect(r.headers.get("content-disposition")).toBe(`attachment; filename="headcount-${todayIso.replaceAll("-", "")}.csv"`);
    });

    it("bad parameters are 400 with field messages; a bad format is 400", async () => {
      const r = await get(hr, "leave_summary", "?year=1999");
      expect(r.status).toBe(400);
      const body = await r.json();
      expect(body.fieldErrors.year[0]).toMatch(/2000/);
      expect((await get(hr, "headcount", "?format=xlsx")).status).toBe(400);
      expect((await get(hr, "headcount", "?asOf=nope&format=csv")).status).toBe(400);
    });

    it("a department manager's export holds only their department", async () => {
      const r = await get(manager, "leave_balances", "?format=csv&year=2026");
      const text = await r.text();
      expect(text).toContain("Eng Permanent");
      expect(text).not.toContain("Sales Permanent");
    });
  });
});
