import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { auditLogs, outboxEvents } from "@/modules/core/db/schema";
import { publishEvent } from "@/modules/core/audit/outbox";
import { withTenant } from "@/modules/core/tenancy/withTenant";
import { logger } from "@/lib/logger";
import { MAX_ATTEMPTS, processOutboxBatch, safeErr } from "@/modules/core/events/consumer";
import { clearEventHandlers, listEventHandlers, registerEventHandler } from "@/modules/core/events/registry";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import type { RequestContext } from "@/modules/core/tenancy/context";
import { registerEventHandlers } from "@/app/_lib/eventBootstrap";
import { leaveBalances, leaveRequests } from "@/modules/hrm/db/schema";
import * as leave from "@/modules/hrm/service/leave";
import * as lt from "@/modules/hrm/service/leaveTypes";
import { asTenant, createTestDatabase, type TestDatabase } from "./helpers/db";
import { ctxFor, provisionWithOwner } from "./helpers/ctx";
import { ctxWithHrm, mkEmployee } from "./helpers/hrmFixtures";
import { addDays, balanceRow, lastWeekday, mondays, outboxRows, stepRows, today } from "./helpers/leaveFixtures";

let t: TestDatabase;
const db = () => t.appDb;
const Y = Number(today().slice(0, 4));

type Tenant = {
  tenantId: string;
  owner: RequestContext;
  hr: RequestContext;
  ann: { id: string };
  pro: { id: string };
};

async function mkTenant(name: string): Promise<Tenant> {
  const a = await provisionWithOwner(t, name, "starter");
  const owner = await ctxFor(t, a.ownerUserId, a.tenantId);
  const ann = await lt.createLeaveType(owner, { name: "Annual", code: "ANN", annualDays: 14, halfDayAllowed: true }, db());
  const pro = await lt.createLeaveType(owner, { name: "Prorated", code: "PRO", annualDays: 14, accrualMethod: "prorated" }, db());
  const off = await lt.createLeaveType(owner, { name: "Off", code: "OFF", annualDays: 9 }, db());
  await lt.deactivateLeaveType(owner, off.id, db());
  const hrEmp = await mkEmployee(t, a.tenantId, {});
  const hr = await ctxWithHrm(
    t,
    a.tenantId,
    { "hrm.leave.apply": "all", "hrm.leave.read": "all", "hrm.leave.approve": "all", "hrm.leave.manage": "all" },
    { employeeId: hrEmp },
  );
  return { tenantId: a.tenantId, owner, hr, ann, pro };
}

const publish = (tenantId: string, type: string, payload: unknown) =>
  withTenant(tenantId, (tx) => publishEvent(tx, tenantId, type, payload), db());
const run = (...tenantIds: string[]) => processOutboxBatch({ db: db(), tenantIds });
const join = (tenantId: string, employeeId: string, joinedOn: string) => publish(tenantId, "EmployeeJoined", { employeeId, joinedOn });
const balances = (tenantId: string, employeeId: string, year: number) =>
  asTenant(t.migratorDb, tenantId, (tx) =>
    tx.select().from(leaveBalances).where(and(eq(leaveBalances.employeeId, employeeId), eq(leaveBalances.year, year))),
  );
const entitledByType = async (tenantId: string, employeeId: string, year: number) =>
  Object.fromEntries((await balances(tenantId, employeeId, year)).map((b) => [b.leaveTypeId, Number(b.entitled)]));
const audits = (tenantId: string, action: string, entityId: string) =>
  asTenant(t.migratorDb, tenantId, (tx) =>
    tx.select().from(auditLogs).where(and(eq(auditLogs.action, action), eq(auditLogs.entityId, entityId))),
  );

describe("hrm leave event handlers", () => {
  let a: Tenant;
  let b: Tenant;

  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 10 });
    await seedCatalogs(t.migratorDb);
    a = await mkTenant("Acme");
    b = await mkTenant("Beta");
  });
  beforeAll(() => {
    clearEventHandlers();
    registerEventHandlers();
  });
  afterEach(() => {
    clearEventHandlers();
    registerEventHandlers();
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("registers through the shared event bootstrap (idempotent)", () => {
    registerEventHandlers();
    expect(listEventHandlers("EmployeeJoined").map((h) => h.name)).toEqual(["hrm.leave.seed_balances"]);
    expect(listEventHandlers("EmployeeExited").map((h) => h.name)).toEqual(["hrm.leave.cleanup"]);
  });

  it("approval_steps.actor_user_id is nullable and keeps its foreign key", async () => {
    const r = await t.migratorDb.$client.query(
      `select is_nullable from information_schema.columns where table_name = 'approval_steps' and column_name = 'actor_user_id'`,
    );
    expect(r.rows[0].is_nullable).toBe("YES");
    const fk = await t.migratorDb.$client.query(`select 1 from pg_constraint where conname = 'approval_steps_actor_user_id_users_id_fk'`);
    expect(fk.rowCount).toBe(1);
  });

  describe("EmployeeJoined", () => {
    it("seeds active types: annual in full, prorated by remaining months (July = 7.0), nothing for inactive types", async () => {
      const id = await mkEmployee(t, a.tenantId, { joinedOn: `${Y}-07-01` });
      await join(a.tenantId, id, `${Y}-07-01`);
      expect(await run(a.tenantId)).toMatchObject({ processed: 1, failed: 0 });
      const e = await entitledByType(a.tenantId, id, Y);
      expect(e[a.ann.id]).toBe(14);
      expect(e[a.pro.id]).toBe(7);
      expect(Object.keys(e)).toHaveLength(2);
    });

    it("proration edges: January is the full year, December one month rounded to 0.5, mid-year rounds to the nearest half", async () => {
      const cases: [string, number][] = [
        [`${Y}-01-31`, 14],
        [`${Y}-03-15`, 11.5], // 10/12 * 14 = 11.67
        [`${Y}-11-02`, 2.5], // 2/12 * 14 = 2.33
        [`${Y}-12-31`, 1], // 1/12 * 14 = 1.17
      ];
      for (const [joinedOn, expected] of cases) {
        const id = await mkEmployee(t, a.tenantId, { joinedOn });
        await join(a.tenantId, id, joinedOn);
        await run(a.tenantId);
        expect((await entitledByType(a.tenantId, id, Y))[a.pro.id], joinedOn).toBe(expected);
      }
    });

    it("a late-registered joiner (joined in an earlier year) gets the current year in full; a future joiner gets their joining year", async () => {
      const old = await mkEmployee(t, a.tenantId, { joinedOn: `${Y - 2}-03-10` });
      await join(a.tenantId, old, `${Y - 2}-03-10`);
      const future = await mkEmployee(t, a.tenantId, { joinedOn: `${Y + 1}-10-01` });
      await join(a.tenantId, future, `${Y + 1}-10-01`);
      await run(a.tenantId);
      expect(await entitledByType(a.tenantId, old, Y)).toEqual({ [a.ann.id]: 14, [a.pro.id]: 14 });
      expect(await balances(a.tenantId, old, Y - 2)).toHaveLength(0);
      expect(await entitledByType(a.tenantId, future, Y + 1)).toEqual({ [a.ann.id]: 14, [a.pro.id]: 3.5 }); // 3/12 * 14
      expect(await balances(a.tenantId, future, Y)).toHaveLength(0);
    });

    it("is idempotent: redelivery creates nothing, changes no existing balance and adds no audit row", async () => {
      const id = await mkEmployee(t, a.tenantId, { joinedOn: `${Y}-05-01` });
      await join(a.tenantId, id, `${Y}-05-01`);
      await run(a.tenantId);
      const first = await balances(a.tenantId, id, Y);
      expect(first).toHaveLength(2);
      // HR adjusts one balance, then the event is delivered again (and a third time).
      await asTenant(t.migratorDb, a.tenantId, (tx) =>
        tx.update(leaveBalances).set({ adjusted: "2.0" }).where(eq(leaveBalances.id, first[0]!.id)),
      );
      await join(a.tenantId, id, `${Y}-05-01`);
      await join(a.tenantId, id, `${Y}-05-01`);
      expect(await run(a.tenantId)).toMatchObject({ processed: 2, failed: 0 });
      const second = await balances(a.tenantId, id, Y);
      expect(second.map((x) => [x.id, x.entitled, x.adjusted]).sort()).toEqual(
        first.map((x) => [x.id, x.entitled, x.id === first[0]!.id ? "2.0" : x.adjusted]).sort(),
      );
      expect(await audits(a.tenantId, "leave_balances.seeded", id)).toHaveLength(1);
    });

    it("writes one audit row with a null actor", async () => {
      const id = await mkEmployee(t, a.tenantId, { joinedOn: `${Y}-02-01` });
      await join(a.tenantId, id, `${Y}-02-01`);
      await run(a.tenantId);
      const [row] = await audits(a.tenantId, "leave_balances.seeded", id);
      expect(row).toMatchObject({ actorUserId: null, entityType: "employee", actingAsSupport: false });
      expect(row!.after).toMatchObject({ year: Y });
    });

    it("an unknown, malformed or exited employee is a no-op that is marked processed (no retry loop)", async () => {
      const exited = await mkEmployee(t, a.tenantId, { joinedOn: `${Y}-02-01`, status: "resigned", leftOn: `${Y}-03-01` });
      await join(a.tenantId, newId(), `${Y}-02-01`);
      await join(a.tenantId, exited, `${Y}-02-01`);
      await publish(a.tenantId, "EmployeeJoined", { nonsense: true });
      expect(await run(a.tenantId)).toMatchObject({ processed: 3, failed: 0 });
      expect(await balances(a.tenantId, exited, Y)).toHaveLength(0);
    });

    it("a failing handler does not block other events; its writes roll back and it stops after MAX_ATTEMPTS", async () => {
      const bad = await mkEmployee(t, a.tenantId, { joinedOn: `${Y}-04-01` });
      const good = await mkEmployee(t, a.tenantId, { joinedOn: `${Y}-04-01` });
      let badCalls = 0;
      registerEventHandler("EmployeeJoined", "test.zz_fail", async (_tx, ev) => {
        if ((ev.payload as { employeeId: string }).employeeId === bad) {
          badCalls++;
          throw new Error("boom");
        }
      });
      await join(a.tenantId, bad, `${Y}-04-01`);
      await join(a.tenantId, good, `${Y}-04-01`);
      const r = await run(a.tenantId);
      expect(r).toMatchObject({ processed: 1, failed: 1 });
      expect(await balances(a.tenantId, good, Y)).toHaveLength(2);
      expect(await balances(a.tenantId, bad, Y)).toHaveLength(0); // savepoint rolled back the seeding
      for (let i = 1; i < MAX_ATTEMPTS + 2; i++) await run(a.tenantId);
      expect(badCalls).toBe(MAX_ATTEMPTS);
      const [ev] = (await asTenant(t.migratorDb, a.tenantId, (tx) => tx.select().from(outboxEvents).where(eq(outboxEvents.type, "EmployeeJoined")))).filter(
        (e) => (e.payload as { employeeId?: string }).employeeId === bad,
      );
      expect(ev).toMatchObject({ attempts: MAX_ATTEMPTS, processedAt: null });
    });

    it("runs each event in its own tenant's context", async () => {
      const ea = await mkEmployee(t, a.tenantId, { joinedOn: `${Y}-06-01` });
      const eb = await mkEmployee(t, b.tenantId, { joinedOn: `${Y}-06-01` });
      await join(a.tenantId, ea, `${Y}-06-01`);
      await join(b.tenantId, eb, `${Y}-06-01`);
      expect(await processOutboxBatch({ db: db(), tenantIds: [a.tenantId, b.tenantId] })).toMatchObject({ failed: 0 });
      expect(Object.keys(await entitledByType(a.tenantId, ea, Y)).sort()).toEqual([a.ann.id, a.pro.id].sort());
      expect(Object.keys(await entitledByType(b.tenantId, eb, Y)).sort()).toEqual([b.ann.id, b.pro.id].sort());
      // Each balance belongs to its own tenant; an A event naming a B employee seeds nothing anywhere.
      await join(a.tenantId, eb, `${Y}-06-01`);
      await run(a.tenantId);
      expect(await balances(a.tenantId, eb, Y)).toHaveLength(0);
      expect(await balances(b.tenantId, eb, Y)).toHaveLength(2);
      const rows = await asTenant(t.migratorDb, b.tenantId, (tx) => tx.select({ t: leaveBalances.tenantId }).from(leaveBalances));
      expect(new Set(rows.map((r) => r.t))).toEqual(new Set([b.tenantId]));
    });
  });

  describe("EmployeeExited", () => {
    async function leaver() {
      const id = await mkEmployee(t, a.tenantId, { joinedOn: `${Y - 3}-01-01` });
      const apply = (fromDate: string, toDate: string) =>
        leave.applyLeave(a.hr, { employeeId: id, leaveTypeId: a.ann.id, fromDate, toDate }, db());
      const [w0, w1] = mondays(2) as [string, string];
      const past = lastWeekday();
      const pastReq = await apply(past, past);
      await leave.decideLeave(a.hr, pastReq.id, { decision: "approve" }, db());
      const futureReq = await apply(w0, addDays(w0, 1));
      await leave.decideLeave(a.hr, futureReq.id, { decision: "approve", note: "Approved by boss" }, db());
      const pendingReq = await apply(w1, w1);
      return { id, past, pastReq, futureReq, pendingReq, w0, w1 };
    }
    const status = async (id: string) =>
      (await asTenant(t.migratorDb, a.tenantId, (tx) => tx.select().from(leaveRequests).where(eq(leaveRequests.id, id))))[0]!;

    it("cancels pending and future-approved leave, leaves past approved, releases balances and publishes LeaveCancelled", async () => {
      const l = await leaver();
      const futureYear = Number(l.w0.slice(0, 4));
      const pastYear = Number(l.past.slice(0, 4));
      const before = await balanceRow(t, a.tenantId, l.id, a.ann.id, futureYear);
      expect(before!.taken).toBeGreaterThanOrEqual(2);
      await publish(a.tenantId, "EmployeeExited", { employeeId: l.id, leftOn: today(), status: "resigned", membershipId: null });
      expect(await run(a.tenantId)).toMatchObject({ failed: 0 });

      const pending = await status(l.pendingReq.id);
      expect(pending).toMatchObject({ status: "cancelled", decisionNote: "Employee exited", cancelledBy: null });
      const future = await status(l.futureReq.id);
      expect(future).toMatchObject({ status: "cancelled", decisionNote: "Approved by boss", cancelledBy: null }); // approver's note kept
      expect((await status(l.pastReq.id)).status).toBe("approved");

      const after = await balanceRow(t, a.tenantId, l.id, a.ann.id, futureYear);
      const pastTaken = pastYear === futureYear ? 1 : 0;
      expect(after!.taken).toBe(pastTaken);
      if (pastYear !== futureYear) expect((await balanceRow(t, a.tenantId, l.id, a.ann.id, pastYear))!.taken).toBe(1);

      expect(await outboxRows(t, a.tenantId, "LeaveCancelled", l.futureReq.id)).toHaveLength(1);
      expect(await outboxRows(t, a.tenantId, "LeaveCancelled", l.pendingReq.id)).toHaveLength(0);
      expect(await outboxRows(t, a.tenantId, "LeaveCancelled", l.pastReq.id)).toHaveLength(0);

      for (const r of [l.pendingReq, l.futureReq]) {
        const steps = await stepRows(t, a.tenantId, r.id);
        const last = steps[steps.length - 1]!;
        expect(last).toMatchObject({ decision: "cancelled", actorUserId: null, actorEmployeeId: null, note: "Employee exited" }); // exit reason on the step
        const [row] = (await audits(a.tenantId, "leave.cancelled", r.id));
        expect(row).toMatchObject({ actorUserId: null, entityType: "leave_request" });
      }
      expect((await stepRows(t, a.tenantId, l.pastReq.id)).map((s) => s.decision)).toEqual(["submitted", "approved"]);
    });

    it("is idempotent: redelivery changes nothing (no extra steps, audit rows or events)", async () => {
      const l = await leaver();
      const ev = { employeeId: l.id, leftOn: today() };
      await publish(a.tenantId, "EmployeeExited", ev);
      await run(a.tenantId);
      const snapshot = async () => ({
        steps: (await stepRows(t, a.tenantId, l.futureReq.id)).length + (await stepRows(t, a.tenantId, l.pendingReq.id)).length,
        audit: (await audits(a.tenantId, "leave.cancelled", l.futureReq.id)).length,
        events: (await outboxRows(t, a.tenantId, "LeaveCancelled", l.futureReq.id)).length,
        taken: (await balanceRow(t, a.tenantId, l.id, a.ann.id, Number(l.w0.slice(0, 4))))!.taken,
      });
      const first = await snapshot();
      await publish(a.tenantId, "EmployeeExited", ev);
      await publish(a.tenantId, "EmployeeExited", ev);
      expect(await run(a.tenantId)).toMatchObject({ processed: 2, failed: 0 });
      expect(await snapshot()).toEqual(first);
    });

    it("an approved request starting on leftOn is kept; one starting the day after is cancelled", async () => {
      const id = await mkEmployee(t, a.tenantId, { joinedOn: `${Y - 3}-01-01` });
      const [mon] = mondays(1) as [string];
      const r0 = await leave.applyLeave(a.hr, { employeeId: id, leaveTypeId: a.ann.id, fromDate: mon, toDate: mon }, db());
      const r1 = await leave.applyLeave(a.hr, { employeeId: id, leaveTypeId: a.ann.id, fromDate: addDays(mon, 1), toDate: addDays(mon, 1) }, db());
      await leave.decideLeave(a.hr, r0.id, { decision: "approve" }, db());
      await leave.decideLeave(a.hr, r1.id, { decision: "approve" }, db());
      await publish(a.tenantId, "EmployeeExited", { employeeId: id, leftOn: mon });
      await run(a.tenantId);
      expect((await status(r0.id)).status).toBe("approved");
      expect((await status(r1.id)).status).toBe("cancelled");
    });

    it("an unknown employee or malformed payload is a no-op that is marked processed; a malformed one logs a warning without contents", async () => {
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      await publish(a.tenantId, "EmployeeExited", { employeeId: newId(), leftOn: today() });
      await publish(a.tenantId, "EmployeeExited", { oops: "secret-value" });
      expect(await run(a.tenantId)).toMatchObject({ processed: 2, failed: 0 });
      expect(warn).toHaveBeenCalledTimes(1);
      const [, fields] = warn.mock.calls[0]!;
      expect(fields).toMatchObject({ type: "EmployeeExited", handler: "hrm.leave.cleanup" });
      expect(JSON.stringify(warn.mock.calls)).not.toContain("secret-value");
      warn.mockRestore();
    });

    it("approved leave that straddles leftOn is kept whole (truncation is a deferred HR decision)", async () => {
      const id = await mkEmployee(t, a.tenantId, { joinedOn: `${Y - 3}-01-01` });
      const [mon] = mondays(1) as [string];
      const r = await leave.applyLeave(a.hr, { employeeId: id, leaveTypeId: a.ann.id, fromDate: mon, toDate: addDays(mon, 4) }, db());
      await leave.decideLeave(a.hr, r.id, { decision: "approve" }, db());
      await publish(a.tenantId, "EmployeeExited", { employeeId: id, leftOn: addDays(mon, 2) });
      await run(a.tenantId);
      expect((await status(r.id)).status).toBe("approved");
      expect((await balanceRow(t, a.tenantId, id, a.ann.id, Number(mon.slice(0, 4))))!.taken).toBe(5);
    });

    it("a balance inconsistency aborts the exit event with an identifiable error code and leaves the event retryable", async () => {
      const l = await leaver();
      const year = Number(l.w0.slice(0, 4));
      await asTenant(t.migratorDb, a.tenantId, (tx) =>
        tx.update(leaveBalances).set({ taken: "0.0" }).where(and(eq(leaveBalances.employeeId, l.id), eq(leaveBalances.year, year))),
      );
      const failure = await withTenant(
        a.tenantId,
        async (tx) => {
          try {
            await (await import("@/modules/hrm/service/leaveHandlers")).cancelLeaveOfLeaver(tx, {
              id: "x", tenantId: a.tenantId, type: "EmployeeExited", payload: { employeeId: l.id, leftOn: today() },
            });
          } catch (e) {
            return safeErr(e);
          }
          return null;
        },
        db(),
      );
      expect(failure).toEqual({ error: "ConflictError", code: "LEAVE_BALANCE_INCONSISTENT" });
      expect((await status(l.futureReq.id)).status).toBe("approved");
    });

    it("another tenant's exit event never touches this tenant's requests", async () => {
      const l = await leaver();
      await publish(b.tenantId, "EmployeeExited", { employeeId: l.id, leftOn: today() });
      expect(await run(b.tenantId)).toMatchObject({ processed: 1, failed: 0 });
      expect((await status(l.pendingReq.id)).status).toBe("pending");
      expect((await status(l.futureReq.id)).status).toBe("approved");
    });
  });
});
