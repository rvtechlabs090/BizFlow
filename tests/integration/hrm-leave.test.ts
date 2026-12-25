import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import type { RequestContext } from "@/modules/core/tenancy/context";
import * as leave from "@/modules/hrm/service/leave";
import * as bal from "@/modules/hrm/service/leaveBalances";
import * as hrm from "@/modules/hrm";
import { employees } from "@/modules/hrm/db/schema";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";
import { ctxFor, provisionWithOwner } from "./helpers/ctx";
import { ctxWithHrm, mkDepartment, mkEmployee } from "./helpers/hrmFixtures";
import {
  addDays,
  auditRows,
  balanceRow,
  lastWeekday,
  mkHoliday,
  mkLeaveTypes,
  mondays,
  nextSaturday,
  outboxRows,
  stepRows,
  today,
} from "./helpers/leaveFixtures";

let t: TestDatabase;
const db = () => t.appDb;

const code = (e: unknown) => (e as { code?: string }).code;

describe("hrm leave requests", () => {
  let tenantId: string;
  let owner: RequestContext;
  let types: Awaited<ReturnType<typeof mkLeaveTypes>>;
  let hr: RequestContext; // manage + approve + read at all, linked to its own employee
  let hrEmployeeId: string;
  let dept: string;

  const EMPLOYEE_GRANTS = { "hrm.leave.apply": "all", "hrm.leave.read": "own" } as const;

  /** A fresh employee in `dept` with an employee-role context. */
  async function newEmployee(over: Parameters<typeof mkEmployee>[2] = {}) {
    const id = await mkEmployee(t, tenantId, { departmentId: dept, ...over });
    const ctx = await ctxWithHrm(t, tenantId, EMPLOYEE_GRANTS, { employeeId: id });
    return { id, ctx };
  }

  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 10 });
    await seedCatalogs(t.migratorDb);
    const a = await provisionWithOwner(t, "Acme", "starter");
    tenantId = a.tenantId;
    owner = await ctxFor(t, a.ownerUserId, tenantId);
    types = await mkLeaveTypes(owner, db());
    dept = await mkDepartment(t, tenantId);
    hrEmployeeId = await mkEmployee(t, tenantId, { departmentId: dept });
    hr = await ctxWithHrm(
      t,
      tenantId,
      { "hrm.leave.apply": "all", "hrm.leave.read": "all", "hrm.leave.approve": "all", "hrm.leave.manage": "all" },
      { employeeId: hrEmployeeId },
    );
  });
  afterAll(async () => {
    await t?.drop();
  });

  describe("apply", () => {
    it("creates a pending request, counts working days and reserves the balance as pending", async () => {
      const e = await newEmployee();
      const [mon] = mondays(1);
      const r = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: mon!, toDate: addDays(mon!, 6), reason: "Trip" }, db());
      expect(r).toMatchObject({ status: "pending", days: 5, employeeId: e.id, leaveTypeCode: "ANN", reason: "Trip", halfDayPart: null });
      expect(r.employeeName).toBe("Test Employee");
      expect(r).not.toHaveProperty("nic");
      const [b] = (await bal.getMyBalances(e.ctx, Number(mon!.slice(0, 4)), db())).filter((x) => x.leaveTypeCode === "ANN");
      expect(b).toMatchObject({ entitled: 5, taken: 0, pending: 5, available: 0 });
      const steps = await stepRows(t, tenantId, r.id);
      expect(steps.map((s) => s.decision)).toEqual(["submitted"]);
      const audits = await auditRows(t, tenantId, r.id);
      expect(audits.map((x) => x.action)).toEqual(["leave.requested"]);
      expect(JSON.stringify(audits[0]!.after)).not.toContain("Trip");
    });

    it("refuses more than the available balance; unpaid and allow-negative types may go below zero", async () => {
      const e = await newEmployee();
      const [w0, w1] = mondays(2);
      await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: w0!, toDate: addDays(w0!, 3) }, db()); // 4 of 5
      const err = await rejection(leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: w1!, toDate: addDays(w1!, 1) }, db()));
      expect(err).toBeInstanceOf(ConflictError);
      expect(code(err)).toBe("LEAVE_INSUFFICIENT_BALANCE");
      // half a day still fits
      const half = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: w1!, toDate: w1!, halfDayPart: "first" }, db());
      expect(half.days).toBe(0.5);
      const unpaid = await leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: addDays(w1!, 1), toDate: addDays(w1!, 4) }, db());
      expect(unpaid.days).toBe(4);
      const adv = await leave.applyLeave(e.ctx, { leaveTypeId: types.negative.id, fromDate: addDays(w0!, 4), toDate: addDays(w0!, 4) }, db());
      await leave.decideLeave(hr, adv.id, { decision: "approve" }, db());
      const adv2 = await leave.applyLeave(e.ctx, { leaveTypeId: types.negative.id, fromDate: addDays(w1!, 7), toDate: addDays(w1!, 8) }, db());
      await leave.decideLeave(hr, adv2.id, { decision: "approve" }, db());
      const b = (await bal.getEmployeeBalances(hr, e.id, Number(w0!.slice(0, 4)), db())).find((x) => x.leaveTypeCode === "ADV")!;
      expect(b).toMatchObject({ entitled: 1, taken: 3, available: -2 });
    });

    it("weekend-only ranges, a half day on a weekend and a range of only holidays have no working days", async () => {
      const e = await newEmployee();
      const sat = nextSaturday();
      for (const input of [
        { leaveTypeId: types.annual.id, fromDate: sat, toDate: addDays(sat, 1) },
        { leaveTypeId: types.annual.id, fromDate: sat, toDate: sat, halfDayPart: "second" },
      ]) {
        const err = await rejection(leave.applyLeave(e.ctx, input, db()));
        expect(code(err)).toBe("LEAVE_NO_WORKING_DAYS");
      }
    });

    it("excludes holidays from the count", async () => {
      const e = await newEmployee();
      const mon = mondays(30)[25]!;
      await mkHoliday(t, tenantId, addDays(mon, 2));
      const r = await leave.applyLeave(e.ctx, { leaveTypeId: types.noHalf.id, fromDate: mon, toDate: addDays(mon, 4) }, db());
      expect(r.days).toBe(4);
      const err = await rejection(
        leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: addDays(mon, 2), toDate: addDays(mon, 2), halfDayPart: "first" }, db()),
      );
      expect(code(err)).toBe("LEAVE_NO_WORKING_DAYS");
    });

    it("half-day rules: type must allow it, single day only, first+second coexist, same half conflicts", async () => {
      const e = await newEmployee();
      const [mon] = mondays(1);
      const noHalf = await rejection(
        leave.applyLeave(e.ctx, { leaveTypeId: types.noHalf.id, fromDate: mon!, toDate: mon!, halfDayPart: "first" }, db()),
      );
      expect(code(noHalf)).toBe("LEAVE_HALF_DAY_NOT_ALLOWED");
      const range = await rejection(
        leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: mon!, toDate: addDays(mon!, 1), halfDayPart: "first" }, db()),
      );
      expect(range).toBeInstanceOf(ValidationError);
      const first = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: mon!, toDate: mon!, halfDayPart: "first" }, db());
      const second = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: mon!, toDate: mon!, halfDayPart: "second" }, db());
      expect([first.days, second.days]).toEqual([0.5, 0.5]);
      const dup = await rejection(
        leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: mon!, toDate: mon!, halfDayPart: "first" }, db()),
      );
      expect(code(dup)).toBe("LEAVE_OVERLAP");
      const full = await rejection(leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: mon!, toDate: mon! }, db()));
      expect(code(full)).toBe("LEAVE_OVERLAP");
    });

    it("refuses overlap with pending/approved requests but not with rejected/cancelled ones", async () => {
      const e = await newEmployee();
      const [mon] = mondays(1);
      const r1 = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: mon!, toDate: addDays(mon!, 1) }, db());
      const err = await rejection(leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: addDays(mon!, 1), toDate: addDays(mon!, 2) }, db()));
      expect(code(err)).toBe("LEAVE_OVERLAP");
      await leave.decideLeave(hr, r1.id, { decision: "approve" }, db());
      expect(code(await rejection(leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: mon!, toDate: mon! }, db())))).toBe("LEAVE_OVERLAP");
      await leave.cancelLeave(e.ctx, r1.id, {}, db());
      const again = await leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: mon!, toDate: addDays(mon!, 1) }, db());
      await leave.decideLeave(hr, again.id, { decision: "reject", note: "Nope" }, db());
      await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: mon!, toDate: addDays(mon!, 1) }, db());
    });

    it("date rules: year span, past start (employee vs HR), horizon, inverted and impossible dates", async () => {
      const e = await newEmployee();
      const y = Number(today().slice(0, 4));
      const span = await rejection(leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: `${y}-12-31`, toDate: `${y + 1}-01-01` }, db()));
      expect(code(span)).toBe("LEAVE_SPANS_YEARS");
      const past = lastWeekday();
      const pastErr = await rejection(leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: past, toDate: past }, db()));
      expect(code(pastErr)).toBe("LEAVE_DATE_RANGE");
      const backdated = await leave.applyLeave(hr, { employeeId: e.id, leaveTypeId: types.unpaid.id, fromDate: past, toDate: past }, db());
      expect(backdated.status).toBe("pending");
      let far = addDays(today(), 400);
      const farErr = await rejection(leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: far, toDate: far }, db()));
      expect(code(farErr)).toBe("LEAVE_DATE_RANGE");
      far = addDays(today(), 367);
      expect(code(await rejection(leave.applyLeave(hr, { employeeId: e.id, leaveTypeId: types.unpaid.id, fromDate: far, toDate: far }, db())))).toBe(
        "LEAVE_DATE_RANGE",
      );
      const [mon] = mondays(1);
      expect(await rejection(leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: addDays(mon!, 1), toDate: mon! }, db()))).toBeInstanceOf(
        ValidationError,
      );
      expect(await rejection(leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: `${y + 1}-02-30`, toDate: `${y + 1}-02-30` }, db()))).toBeInstanceOf(
        ValidationError,
      );
      expect(await rejection(leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: mon!, toDate: mon!, reason: "x".repeat(501) }, db()))).toBeInstanceOf(
        ValidationError,
      );
      expect(await rejection(leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: mon!, toDate: mon!, extra: 1 }, db()))).toBeInstanceOf(
        ValidationError,
      );
    });

    it("exited employees cannot apply or be applied for; inactive and unknown types are refused", async () => {
      const gone = await newEmployee({ status: "resigned", leftOn: "2026-01-31" });
      const [mon] = mondays(1);
      expect(code(await rejection(leave.applyLeave(gone.ctx, { leaveTypeId: types.unpaid.id, fromDate: mon!, toDate: mon! }, db())))).toBe("EMPLOYEE_EXITED");
      expect(
        code(await rejection(leave.applyLeave(hr, { employeeId: gone.id, leaveTypeId: types.unpaid.id, fromDate: mon!, toDate: mon! }, db()))),
      ).toBe("EMPLOYEE_EXITED");
      const e = await newEmployee();
      expect(code(await rejection(leave.applyLeave(e.ctx, { leaveTypeId: types.inactive.id, fromDate: mon!, toDate: mon! }, db())))).toBe(
        "LEAVE_TYPE_INACTIVE",
      );
      expect(await rejection(leave.applyLeave(e.ctx, { leaveTypeId: "00000000-0000-7000-8000-000000000000", fromDate: mon!, toDate: mon! }, db()))).toBeInstanceOf(
        NotFoundError,
      );
      expect(await rejection(leave.applyLeave(e.ctx, { leaveTypeId: "nope", fromDate: mon!, toDate: mon! }, db()))).toBeInstanceOf(NotFoundError);
    });

    it("applying for someone else needs leave.manage; a login without an employee record cannot apply for itself", async () => {
      const e = await newEmployee();
      const other = await newEmployee();
      const [mon] = mondays(1);
      expect(
        code(await rejection(leave.applyLeave(e.ctx, { employeeId: other.id, leaveTypeId: types.unpaid.id, fromDate: mon!, toDate: mon! }, db()))),
      ).toBe("PERMISSION_DENIED");
      const unlinked = await ctxWithHrm(t, tenantId, ["hrm.leave.apply"]);
      expect(code(await rejection(leave.applyLeave(unlinked, { leaveTypeId: types.unpaid.id, fromDate: mon!, toDate: mon! }, db())))).toBe(
        "NO_EMPLOYEE_RECORD",
      );
      const onBehalf = await leave.applyLeave(hr, { employeeId: other.id, leaveTypeId: types.unpaid.id, fromDate: mon!, toDate: mon! }, db());
      expect(onBehalf.employeeId).toBe(other.id);
      const none = await ctxWithHrm(t, tenantId, ["hrm.leave.read"], { employeeId: e.id });
      expect(await rejection(leave.applyLeave(none, { leaveTypeId: types.unpaid.id, fromDate: mon!, toDate: mon! }, db()))).toBeInstanceOf(ForbiddenError);
    });
  });

  describe("decide and cancel", () => {
    it("approve moves pending to taken, writes history, audit and exactly one LeaveApproved event", async () => {
      const e = await newEmployee();
      const [mon] = mondays(1);
      const year = Number(mon!.slice(0, 4));
      const r = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: mon!, toDate: addDays(mon!, 1), reason: "Family" }, db());
      const ok = await leave.decideLeave(hr, r.id, { decision: "approve", note: "Enjoy" }, db());
      expect(ok).toMatchObject({ status: "approved", decidedBy: hr.userId, decisionNote: "Enjoy" });
      expect(await balanceRow(t, tenantId, e.id, types.annual.id, year)).toMatchObject({ entitled: 5, taken: 2 });
      const b = (await bal.getMyBalances(e.ctx, year, db())).find((x) => x.leaveTypeCode === "ANN")!;
      expect(b).toMatchObject({ taken: 2, pending: 0, available: 3 });
      const events = await outboxRows(t, tenantId, "LeaveApproved", r.id);
      expect(events).toHaveLength(1);
      expect(events[0]!.payload).toEqual({
        requestId: r.id,
        employeeId: e.id,
        leaveTypeCode: "ANN",
        fromDate: mon,
        toDate: addDays(mon!, 1),
        days: 2,
        halfDayPart: null,
      });
      const audits = await auditRows(t, tenantId, r.id);
      expect(audits.map((x) => x.action)).toEqual(["leave.requested", "leave.approved"]);
      expect(JSON.stringify(audits.map((x) => [x.before, x.after]))).not.toMatch(/Enjoy|Family/);
      const detail = await leave.getLeaveRequest(e.ctx, r.id, db());
      expect(detail.history.map((h) => [h.stepNo, h.decision, h.note])).toEqual([
        [1, "submitted", null],
        [2, "approved", "Enjoy"],
      ]);
      expect(detail.history[1]!.actorEmployeeId).toBe(hrEmployeeId);
      const again = await rejection(leave.decideLeave(hr, r.id, { decision: "approve" }, db()));
      expect(code(again)).toBe("LEAVE_NOT_PENDING");
      expect(code(await rejection(leave.decideLeave(hr, r.id, { decision: "reject", note: "Not now" }, db())))).toBe("LEAVE_NOT_PENDING");
      expect(await outboxRows(t, tenantId, "LeaveApproved", r.id)).toHaveLength(1);
    });

    it("reject releases the pending days; a rejected request cannot be cancelled or approved", async () => {
      const e = await newEmployee();
      const [mon] = mondays(1);
      const year = Number(mon!.slice(0, 4));
      const r = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: mon!, toDate: addDays(mon!, 4) }, db());
      expect((await bal.getMyBalances(e.ctx, year, db())).find((x) => x.leaveTypeCode === "ANN")!.available).toBe(0);
      const rej = await leave.decideLeave(hr, r.id, { decision: "reject", note: "Busy" }, db());
      expect(rej.status).toBe("rejected");
      expect((await bal.getMyBalances(e.ctx, year, db())).find((x) => x.leaveTypeCode === "ANN")).toMatchObject({ pending: 0, available: 5, taken: 0 });
      expect(code(await rejection(leave.cancelLeave(e.ctx, r.id, {}, db())))).toBe("LEAVE_NOT_PENDING");
      expect(code(await rejection(leave.decideLeave(hr, r.id, { decision: "approve" }, db())))).toBe("LEAVE_NOT_PENDING");
      expect((await auditRows(t, tenantId, r.id)).map((x) => x.action)).toEqual(["leave.requested", "leave.rejected"]);
      expect(await outboxRows(t, tenantId, "LeaveApproved", r.id)).toHaveLength(0);
    });

    it("approve after the balance was adjusted down fails cleanly", async () => {
      const e = await newEmployee();
      const [mon] = mondays(1);
      const year = Number(mon!.slice(0, 4));
      const r = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: mon!, toDate: addDays(mon!, 2) }, db());
      await bal.adjustBalance(hr, e.id, types.annual.id, year, -3, "Correction", db());
      const err = await rejection(leave.decideLeave(hr, r.id, { decision: "approve" }, db()));
      expect(code(err)).toBe("LEAVE_INSUFFICIENT_BALANCE");
      expect((await leave.getLeaveRequest(hr, r.id, db())).status).toBe("pending");
      expect(await balanceRow(t, tenantId, e.id, types.annual.id, year)).toMatchObject({ taken: 0, adjusted: -3 });
      expect(await stepRows(t, tenantId, r.id)).toHaveLength(1);
    });

    it("cancel: applicant cancels pending and future approved (days returned, LeaveCancelled once); state machine holds", async () => {
      const e = await newEmployee();
      const [mon] = mondays(1);
      const year = Number(mon!.slice(0, 4));
      const p = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: mon!, toDate: mon! }, db());
      const c1 = await leave.cancelLeave(e.ctx, p.id, { note: "Plans changed" }, db());
      expect(c1).toMatchObject({ status: "cancelled", cancelledBy: e.ctx.userId });
      expect(await outboxRows(t, tenantId, "LeaveCancelled", p.id)).toHaveLength(0);
      const a = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: mon!, toDate: addDays(mon!, 1) }, db());
      await leave.decideLeave(hr, a.id, { decision: "approve" }, db());
      expect((await balanceRow(t, tenantId, e.id, types.annual.id, year))!.taken).toBe(2);
      await leave.cancelLeave(e.ctx, a.id, {}, db());
      expect((await balanceRow(t, tenantId, e.id, types.annual.id, year))!.taken).toBe(0);
      const ev = await outboxRows(t, tenantId, "LeaveCancelled", a.id);
      expect(ev).toHaveLength(1);
      expect(ev[0]!.payload).toEqual({ requestId: a.id, employeeId: e.id, fromDate: mon, toDate: addDays(mon!, 1) });
      expect((await stepRows(t, tenantId, a.id)).map((s) => s.decision)).toEqual(["submitted", "approved", "cancelled"]);
      expect((await auditRows(t, tenantId, a.id)).map((x) => x.action)).toEqual(["leave.requested", "leave.approved", "leave.cancelled"]);
      expect(code(await rejection(leave.cancelLeave(e.ctx, a.id, {}, db())))).toBe("LEAVE_NOT_PENDING");
      expect(code(await rejection(leave.decideLeave(hr, a.id, { decision: "approve" }, db())))).toBe("LEAVE_NOT_PENDING");
      expect(await outboxRows(t, tenantId, "LeaveCancelled", a.id)).toHaveLength(1);
    });

    it("approved leave that already started: applicant refused, HR may cancel", async () => {
      const e = await newEmployee();
      const past = lastWeekday();
      const r = await leave.applyLeave(hr, { employeeId: e.id, leaveTypeId: types.noHalf.id, fromDate: past, toDate: past }, db());
      await leave.decideLeave(hr, r.id, { decision: "approve" }, db());
      expect(code(await rejection(leave.cancelLeave(e.ctx, r.id, {}, db())))).toBe("LEAVE_ALREADY_STARTED");
      const c = await leave.cancelLeave(hr, r.id, { note: "HR fix" }, db());
      expect(c.status).toBe("cancelled");
      expect((await balanceRow(t, tenantId, e.id, types.noHalf.id, Number(past.slice(0, 4))))!.taken).toBe(0);
      // a pending request whose start passed can still be withdrawn by the applicant
      const p = await leave.applyLeave(hr, { employeeId: e.id, leaveTypeId: types.unpaid.id, fromDate: past, toDate: past }, db());
      expect((await leave.cancelLeave(e.ctx, p.id, {}, db())).status).toBe("cancelled");
    });

    it("another employee cannot cancel or decide; malformed and unknown ids are not found", async () => {
      const e = await newEmployee();
      const other = await newEmployee();
      const [mon] = mondays(1);
      const r = await leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: mon!, toDate: mon! }, db());
      expect(await rejection(leave.cancelLeave(other.ctx, r.id, {}, db()))).toBeInstanceOf(NotFoundError);
      expect(await rejection(leave.decideLeave(other.ctx, r.id, { decision: "approve" }, db()))).toBeInstanceOf(ForbiddenError);
      expect(await rejection(leave.getLeaveRequest(other.ctx, r.id, db()))).toBeInstanceOf(NotFoundError);
      for (const bad of ["x", "00000000-0000-7000-8000-000000000000"]) {
        expect(await rejection(leave.decideLeave(hr, bad, { decision: "approve" }, db()))).toBeInstanceOf(NotFoundError);
        expect(await rejection(leave.cancelLeave(hr, bad, {}, db()))).toBeInstanceOf(NotFoundError);
        expect(await rejection(leave.getLeaveRequest(hr, bad, db()))).toBeInstanceOf(NotFoundError);
      }
      expect(await rejection(leave.decideLeave(hr, r.id, { decision: "maybe" }, db()))).toBeInstanceOf(ValidationError);
    });

    it("an exited employee's pending request cannot be approved but can be rejected (days released)", async () => {
      const e = await newEmployee();
      const [w0, w1] = mondays(2);
      const year = Number(w0!.slice(0, 4));
      const r1 = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: w0!, toDate: addDays(w0!, 1) }, db());
      const r2 = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: w1!, toDate: addDays(w1!, 1) }, db());
      await asTenant(t.migratorDb, tenantId, (tx) => tx.update(employees).set({ status: "terminated", leftOn: today() }).where(eq(employees.id, e.id)));
      expect(code(await rejection(leave.decideLeave(hr, r1.id, { decision: "approve" }, db())))).toBe("EMPLOYEE_EXITED");
      expect((await leave.getLeaveRequest(hr, r1.id, db())).status).toBe("pending");
      expect((await leave.decideLeave(hr, r2.id, { decision: "reject", note: "Left" }, db())).status).toBe("rejected");
      expect((await bal.getEmployeeBalances(hr, e.id, year, db())).find((x) => x.leaveTypeCode === "ANN")).toMatchObject({ pending: 2, taken: 0 });
      expect(await outboxRows(t, tenantId, "LeaveApproved", r1.id)).toHaveLength(0);
    });

    it("cancel never clamps: balance drift fails cleanly and nothing changes", async () => {
      const e = await newEmployee();
      const [mon] = mondays(1);
      const year = Number(mon!.slice(0, 4));
      const r = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: mon!, toDate: addDays(mon!, 1) }, db());
      await leave.decideLeave(hr, r.id, { decision: "approve" }, db());
      await asTenant(t.migratorDb, tenantId, (tx) =>
        tx.execute(sql`update leave_balances set taken = 1 where employee_id = ${e.id} and leave_type_id = ${types.annual.id} and year = ${year}`),
      );
      expect(code(await rejection(leave.cancelLeave(hr, r.id, {}, db())))).toBe("LEAVE_BALANCE_INCONSISTENT");
      expect((await leave.getLeaveRequest(hr, r.id, db())).status).toBe("approved");
      expect((await balanceRow(t, tenantId, e.id, types.annual.id, year))!.taken).toBe(1);
      expect(await stepRows(t, tenantId, r.id)).toHaveLength(2);
      expect(await outboxRows(t, tenantId, "LeaveCancelled", r.id)).toHaveLength(0);
    });

    it("a failure late in the decision rolls back status, balance, history, audit and event together", async () => {
      const e = await newEmployee();
      const [mon] = mondays(1);
      const year = Number(mon!.slice(0, 4));
      const r = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: mon!, toDate: mon! }, db());
      await t.migratorDb.execute(sql`
        create or replace function test_boom() returns trigger language plpgsql as $$
        begin if new.note = 'boom' then raise exception 'boom'; end if; return new; end $$`);
      await t.migratorDb.execute(sql`create trigger test_boom before insert on approval_steps for each row execute function test_boom()`);
      try {
        await rejection(leave.decideLeave(hr, r.id, { decision: "approve", note: "boom" }, db()));
      } finally {
        await t.migratorDb.execute(sql`drop trigger test_boom on approval_steps`);
      }
      expect((await leave.getLeaveRequest(hr, r.id, db())).status).toBe("pending");
      expect((await balanceRow(t, tenantId, e.id, types.annual.id, year))!.taken).toBe(0);
      expect(await stepRows(t, tenantId, r.id)).toHaveLength(1);
      expect((await auditRows(t, tenantId, r.id)).map((x) => x.action)).toEqual(["leave.requested"]);
      expect(await outboxRows(t, tenantId, "LeaveApproved", r.id)).toHaveLength(0);
    });
  });

  describe("balances", () => {
    it("adjustBalance needs manage and a note, steps of 0.5, and is audited with before/after", async () => {
      const e = await newEmployee();
      const year = Number(today().slice(0, 4));
      expect(await rejection(bal.adjustBalance(e.ctx, e.id, types.annual.id, year, 1, "x", db()))).toBeInstanceOf(ForbiddenError);
      expect(await rejection(bal.adjustBalance(hr, e.id, types.annual.id, year, 1, "  ", db()))).toBeInstanceOf(ValidationError);
      expect(await rejection(bal.adjustBalance(hr, e.id, types.annual.id, year, 0.3, "note", db()))).toBeInstanceOf(ValidationError);
      expect(await rejection(bal.adjustBalance(hr, e.id, types.annual.id, year, 0, "note", db()))).toBeInstanceOf(ValidationError);
      expect(await rejection(bal.adjustBalance(hr, "bad", types.annual.id, year, 1, "note", db()))).toBeInstanceOf(NotFoundError);
      expect(await rejection(bal.adjustBalance(hr, e.id, "00000000-0000-7000-8000-000000000000", year, 1, "note", db()))).toBeInstanceOf(NotFoundError);
      const b1 = await bal.adjustBalance(hr, e.id, types.annual.id, year, 1.5, "Overtime credit", db());
      expect(b1).toMatchObject({ entitled: 5, adjusted: 1.5, available: 6.5 });
      const b2 = await bal.adjustBalance(hr, e.id, types.annual.id, year, -0.5, "Fix", db());
      expect(b2.adjusted).toBe(1);
      const row = await asTenant(t.migratorDb, tenantId, (tx) =>
        tx.execute<{ id: string }>(sql`select id from leave_balances where employee_id = ${e.id} and leave_type_id = ${types.annual.id} and year = ${year}`),
      );
      const audits = await auditRows(t, tenantId, row.rows[0]!.id);
      expect(audits.map((a) => a.action)).toEqual(["leave_balance.adjusted", "leave_balance.adjusted"]);
      const first = audits.find((a) => (a.after as { delta: number }).delta === 1.5)!;
      expect(first.before).toMatchObject({ adjusted: 0 });
      expect(first.after).toMatchObject({ adjusted: 1.5, delta: 1.5, note: "Overtime credit" });
    });

    it("adjustBalance keeps the total adjustment within the column range", async () => {
      const e = await newEmployee();
      const year = Number(today().slice(0, 4));
      await bal.adjustBalance(hr, e.id, types.annual.id, year, 365, "a", db());
      await bal.adjustBalance(hr, e.id, types.annual.id, year, 365, "b", db());
      expect(await rejection(bal.adjustBalance(hr, e.id, types.annual.id, year, 365.5, "c", db()))).toBeInstanceOf(ValidationError);
      const err = await rejection(bal.adjustBalance(hr, e.id, types.annual.id, year, 365, "c", db()));
      expect(code(err)).toBe("LEAVE_ADJUSTMENT_RANGE");
      expect((await bal.adjustBalance(hr, e.id, types.annual.id, year, 269.5, "d", db())).adjusted).toBe(999.5);
      expect(code(await rejection(bal.adjustBalance(hr, e.id, types.annual.id, year, 0.5, "e", db())))).toBe("LEAVE_ADJUSTMENT_RANGE");
      expect((await balanceRow(t, tenantId, e.id, types.annual.id, year))!.adjusted).toBe(999.5);
    });

    it("balances are created lazily with the resolved entitlement; prorated types are prorated in the joining year", async () => {
      const year = Number(today().slice(0, 4));
      const pro = await hrm.createLeaveType(owner, { name: "Prorated", code: "PRO", annualDays: 14, accrualMethod: "prorated", halfDayAllowed: true }, db());
      const e = await newEmployee({ joinedOn: `${year}-07-15` });
      const mine = await bal.getMyBalances(e.ctx, year, db());
      expect(mine.find((x) => x.leaveTypeCode === "PRO")!.entitled).toBe(7);
      expect(mine.find((x) => x.leaveTypeCode === "ANN")!.entitled).toBe(5);
      expect(mine.some((x) => x.leaveTypeCode === "OLD")).toBe(false);
      expect(await balanceRow(t, tenantId, e.id, pro.id, year)).toBeUndefined(); // reads write nothing
      expect(bal.proratedEntitlement({ joinedOn: `${year}-11-03` }, { accrualMethod: "prorated" }, 14, year)).toBe(2.5);
      expect(bal.proratedEntitlement({ joinedOn: `${year - 1}-11-03` }, { accrualMethod: "prorated" }, 14, year)).toBe(14);
      expect(bal.proratedEntitlement({ joinedOn: `${year + 1}-01-03` }, { accrualMethod: "annual" }, 14, year)).toBe(0);
      await hrm.deactivateLeaveType(owner, pro.id, db());
    });

    it("an unlinked login sees no balances; getEmployeeBalances is scoped", async () => {
      const unlinked = await ctxWithHrm(t, tenantId, ["hrm.leave.apply"]);
      expect(await bal.getMyBalances(unlinked, undefined, db())).toEqual([]);
      const e = await newEmployee();
      const other = await newEmployee();
      expect((await bal.getEmployeeBalances(e.ctx, e.id, undefined, db())).length).toBeGreaterThan(0);
      expect(await rejection(bal.getEmployeeBalances(e.ctx, other.id, undefined, db()))).toBeInstanceOf(NotFoundError);
      expect(await rejection(bal.getEmployeeBalances(e.ctx, e.id, 1999, db()))).toBeInstanceOf(ValidationError);
    });
  });

  describe("lists", () => {
    it("mine and own-scope readers see only their own requests; filters apply", async () => {
      const e = await newEmployee();
      const other = await newEmployee();
      const [w0, w1] = mondays(2);
      const r1 = await leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: w0!, toDate: w0! }, db());
      const r2 = await leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: w1!, toDate: w1! }, db());
      await leave.applyLeave(other.ctx, { leaveTypeId: types.unpaid.id, fromDate: w0!, toDate: w0! }, db());
      await leave.decideLeave(hr, r2.id, { decision: "approve" }, db());
      const mine = await leave.listLeaveRequests(e.ctx, { mine: true }, db());
      expect(mine.rows.map((r) => r.id).sort()).toEqual([r1.id, r2.id].sort());
      const scoped = await leave.listLeaveRequests(e.ctx, {}, db());
      expect(scoped.rows.every((r) => r.employeeId === e.id)).toBe(true);
      expect((await leave.listLeaveRequests(e.ctx, { mine: true, status: "approved" }, db())).rows.map((r) => r.id)).toEqual([r2.id]);
      expect((await leave.listLeaveRequests(e.ctx, { mine: true, to: addDays(w0!, 1) }, db())).rows.map((r) => r.id)).toEqual([r1.id]);
      const all = await leave.listLeaveRequests(hr, { employeeId: other.id }, db());
      expect(all.rows.every((r) => r.employeeId === other.id)).toBe(true);
      expect(all.total).toBe(1);
      const applyOnly = await ctxWithHrm(t, tenantId, ["hrm.leave.apply"], { employeeId: e.id });
      expect(await rejection(leave.listLeaveRequests(applyOnly, {}, db()))).toBeInstanceOf(ForbiddenError);
      expect((await leave.listLeaveRequests(applyOnly, { mine: true }, db())).total).toBe(2);
      expect(await rejection(leave.listLeaveRequests(hr, { pageSize: 1000 }, db()))).toBeInstanceOf(ValidationError);
    });
  });

  describe("concurrency", () => {
    it("20 concurrent applies of distinct days never exceed the balance: exactly 5 of 1 day each succeed", async () => {
      const e = await newEmployee();
      const weeks = mondays(4);
      const days = weeks.flatMap((m) => [0, 1, 2, 3, 4].map((i) => addDays(m, i)));
      expect(days).toHaveLength(20);
      const results = await Promise.allSettled(
        days.map((d) => leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: d, toDate: d }, db())),
      );
      const ok = results.filter((r) => r.status === "fulfilled");
      const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(ok).toHaveLength(5);
      expect(failed.every((f) => code(f.reason) === "LEAVE_INSUFFICIENT_BALANCE")).toBe(true);
      const year = Number(weeks[0]!.slice(0, 4));
      const b = (await bal.getMyBalances(e.ctx, year, db())).find((x) => x.leaveTypeCode === "ANN")!;
      expect(b.taken + b.pending).toBeLessThanOrEqual(b.entitled);
      expect(b.available).toBe(0);
    });

    it("concurrent applies of the same day: exactly one succeeds, the rest overlap", async () => {
      const e = await newEmployee();
      const [mon] = mondays(1);
      const results = await Promise.allSettled(
        Array.from({ length: 8 }, () => leave.applyLeave(e.ctx, { leaveTypeId: types.unpaid.id, fromDate: mon!, toDate: mon! }, db())),
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((r) => r.status === "rejected").every((r) => code((r as PromiseRejectedResult).reason) === "LEAVE_OVERLAP")).toBe(true);
    });

    it("two concurrent approvals of one request: one wins, taken counted once, one event", async () => {
      const e = await newEmployee();
      const [mon] = mondays(1);
      const year = Number(mon!.slice(0, 4));
      const r = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: mon!, toDate: addDays(mon!, 2) }, db());
      const hr2 = await ctxWithHrm(t, tenantId, ["hrm.leave.approve"]);
      const results = await Promise.allSettled([
        leave.decideLeave(hr, r.id, { decision: "approve" }, db()),
        leave.decideLeave(hr2, r.id, { decision: "approve" }, db()),
        leave.decideLeave(hr2, r.id, { decision: "reject", note: "Not now" }, db()),
      ]);
      expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((x) => x.status === "rejected").every((x) => code((x as PromiseRejectedResult).reason) === "LEAVE_NOT_PENDING")).toBe(true);
      const final = await leave.getLeaveRequest(hr, r.id, db());
      const taken = (await balanceRow(t, tenantId, e.id, types.annual.id, year))!.taken;
      expect(taken).toBe(final.status === "approved" ? 3 : 0);
      expect(await outboxRows(t, tenantId, "LeaveApproved", r.id)).toHaveLength(final.status === "approved" ? 1 : 0);
      expect(await stepRows(t, tenantId, r.id)).toHaveLength(2);
    });

    it("concurrent approve vs cancel settles to one consistent terminal state", async () => {
      for (let i = 0; i < 3; i++) {
        const e = await newEmployee();
        const [mon] = mondays(1);
        const year = Number(mon!.slice(0, 4));
        const r = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: mon!, toDate: addDays(mon!, 1) }, db());
        await Promise.allSettled([leave.decideLeave(hr, r.id, { decision: "approve" }, db()), leave.cancelLeave(e.ctx, r.id, {}, db())]);
        const final = await leave.getLeaveRequest(hr, r.id, db());
        expect(final.status).toBe("cancelled"); // approve-then-cancel or cancel-then-refused approve
        expect((await balanceRow(t, tenantId, e.id, types.annual.id, year))?.taken ?? 0).toBe(0);
        const approvedEvents = (await outboxRows(t, tenantId, "LeaveApproved", r.id)).length;
        expect((await outboxRows(t, tenantId, "LeaveCancelled", r.id)).length).toBe(approvedEvents);
      }
    });

    it("concurrent adjustBalance and applies lose no update and keep the balance consistent", async () => {
      const e = await newEmployee();
      const weeks = mondays(2);
      const year = Number(weeks[0]!.slice(0, 4));
      const days = weeks.flatMap((m) => [0, 1, 2, 3, 4].map((i) => addDays(m, i))).slice(0, 6);
      const results = await Promise.allSettled([
        ...days.map((d) => leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: d, toDate: d }, db())),
        ...[1, 1, -1, 1].map((d, i) => bal.adjustBalance(hr, e.id, types.annual.id, year, d, `adj ${i}`, db())),
      ]);
      const adjusts = results.slice(days.length);
      expect(adjusts.every((r) => r.status === "fulfilled")).toBe(true);
      const row = (await balanceRow(t, tenantId, e.id, types.annual.id, year))!;
      expect(row.adjusted).toBe(2);
      const applied = results.slice(0, days.length).filter((r) => r.status === "fulfilled").length;
      const b = (await bal.getMyBalances(e.ctx, year, db())).find((x) => x.leaveTypeCode === "ANN")!;
      expect(b.pending).toBe(applied);
      expect(b.pending + b.taken).toBeLessThanOrEqual(b.entitled + b.adjusted);
      expect(b.available).toBeGreaterThanOrEqual(0);
    });

    it("two concurrent cancels of an approved request: exactly one succeeds and one LeaveCancelled", async () => {
      const e = await newEmployee();
      const [mon] = mondays(1);
      const year = Number(mon!.slice(0, 4));
      const r = await leave.applyLeave(e.ctx, { leaveTypeId: types.annual.id, fromDate: mon!, toDate: addDays(mon!, 1) }, db());
      await leave.decideLeave(hr, r.id, { decision: "approve" }, db());
      const results = await Promise.allSettled([leave.cancelLeave(e.ctx, r.id, {}, db()), leave.cancelLeave(hr, r.id, {}, db())]);
      expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      expect(code((results.find((x) => x.status === "rejected") as PromiseRejectedResult).reason)).toBe("LEAVE_NOT_PENDING");
      expect((await balanceRow(t, tenantId, e.id, types.annual.id, year))!.taken).toBe(0);
      expect(await outboxRows(t, tenantId, "LeaveCancelled", r.id)).toHaveLength(1);
    });
  });
});
