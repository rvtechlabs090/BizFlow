import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/errors";
import { auditLogs } from "@/modules/core/db/schema";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import type { RequestContext } from "@/modules/core/tenancy/context";
import { leaveBalances } from "@/modules/hrm/db/schema";
import * as hrm from "@/modules/hrm";
import * as bal from "@/modules/hrm/service/leaveBalances";
import * as lt from "@/modules/hrm/service/leaveTypes";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";
import { ctxFor, provisionWithOwner } from "./helpers/ctx";
import { ctxWithHrm, mkDepartment, mkEmployee } from "./helpers/hrmFixtures";
import { today } from "./helpers/leaveFixtures";

let t: TestDatabase;
const db = () => t.appDb;
const Y = Number(today().slice(0, 4));
const NEXT = Y + 1;
const code = (e: unknown) => (e as { code?: string }).code;
const MANAGE_ALL = { "hrm.leave.manage": "all" } as const;

type Fx = { tenantId: string; owner: RequestContext; hr: RequestContext; ann: { id: string }; pro: { id: string } };

async function mkTenant(name: string): Promise<Fx> {
  const a = await provisionWithOwner(t, name, "starter");
  const owner = await ctxFor(t, a.ownerUserId, a.tenantId);
  const ann = await lt.createLeaveType(owner, { name: "Annual", code: "ANN", annualDays: 14, carryForwardMax: 5 }, db());
  const pro = await lt.createLeaveType(owner, { name: "Prorated", code: "PRO", annualDays: 10, accrualMethod: "prorated" }, db());
  const off = await lt.createLeaveType(owner, { name: "Off", code: "OFF", annualDays: 9 }, db());
  await lt.deactivateLeaveType(owner, off.id, db());
  const hr = await ctxWithHrm(t, a.tenantId, MANAGE_ALL);
  return { tenantId: a.tenantId, owner, hr, ann, pro };
}

const rows = (tenantId: string, year: number) =>
  asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(leaveBalances).where(eq(leaveBalances.year, year)));
const seedPrev = (fx: Fx, employeeId: string, typeId: string, v: { entitled: string; taken: string; adjusted?: string; carried?: string }) =>
  asTenant(t.migratorDb, fx.tenantId, (tx) =>
    tx.insert(leaveBalances).values({ tenantId: fx.tenantId, employeeId, leaveTypeId: typeId, year: Y, ...v }),
  );

describe("hrm leave year opening", () => {
  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 10 });
    await seedCatalogs(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("needs leave.manage at all scope: no permission, department scope and other modules are refused", async () => {
    const fx = await mkTenant("Perm");
    const dept = await mkDepartment(t, fx.tenantId);
    const deptMgr = await ctxWithHrm(t, fx.tenantId, { "hrm.leave.manage": "department" }, { departmentIds: [dept] });
    const reader = await ctxWithHrm(t, fx.tenantId, { "hrm.leave.read": "all", "hrm.leave.approve": "all" });
    for (const ctx of [deptMgr, reader]) {
      for (const fn of [bal.openLeaveYear, bal.previewLeaveYear]) {
        const err = await rejection(fn(ctx, NEXT, db()));
        expect(err).toBeInstanceOf(ForbiddenError);
        expect(code(err)).toBe("PERMISSION_DENIED");
      }
    }
    const noModule = { ...fx.hr, enabledModules: new Set(["core"]) };
    expect(code(await rejection(bal.openLeaveYear(noModule, NEXT, db())))).toBe("MODULE_DISABLED");
  });

  it("refuses years other than the current or next, and nonsense", async () => {
    const fx = await mkTenant("Range");
    for (const y of [Y - 1, Y + 2, 1999]) {
      const err = await rejection(bal.openLeaveYear(fx.hr, y, db()));
      expect(err).toBeInstanceOf(y === 1999 ? ValidationError : ConflictError);
      if (y !== 1999) expect(code(err)).toBe("LEAVE_YEAR_RANGE");
    }
    expect(await rejection(bal.previewLeaveYear(fx.hr, Y + 2, db()))).toBeInstanceOf(ConflictError);
    expect(await rejection(bal.openLeaveYear(fx.hr, 2026.5, db()))).toBeInstanceOf(ValidationError);
    await expect(bal.openLeaveYear(fx.hr, Y, db())).resolves.toBeDefined();
  });

  it("creates balances for active employees x active types, caps carry-forward, carries 0 for a negative remainder", async () => {
    const fx = await mkTenant("Carry");
    const e1 = await mkEmployee(t, fx.tenantId, { joinedOn: "2020-01-01" });
    const e2 = await mkEmployee(t, fx.tenantId, { joinedOn: "2020-01-01" });
    const e3 = await mkEmployee(t, fx.tenantId, { joinedOn: "2020-01-01" });
    const e4 = await mkEmployee(t, fx.tenantId, { joinedOn: "2020-01-01", status: "on_notice" });
    await mkEmployee(t, fx.tenantId, { joinedOn: "2020-01-01", status: "resigned", leftOn: `${Y}-02-01` }); // exited: skipped
    await mkEmployee(t, fx.tenantId, { joinedOn: `${NEXT + 1}-01-01` }); // joins after the year: skipped
    await seedPrev(fx, e1, fx.ann.id, { entitled: "14.0", taken: "6.0" }); // 8 left -> capped at 5
    await seedPrev(fx, e2, fx.ann.id, { entitled: "14.0", taken: "12.0", carried: "0.5" }); // 2.5 left -> 2.5
    await seedPrev(fx, e3, fx.ann.id, { entitled: "14.0", taken: "16.0" }); // -2 -> 0
    await seedPrev(fx, e4, fx.pro.id, { entitled: "10.0", taken: "0.0" }); // PRO has no carry-forward -> 0

    const preview = await bal.previewLeaveYear(fx.hr, NEXT, db());
    expect(preview).toEqual({ year: NEXT, employees: 4, balancesToCreate: 8, carryForwardTotal: 7.5, carryForwardNote: bal.CARRY_FORWARD_NOTE });
    expect(bal.CARRY_FORWARD_NOTE).toMatch(/snapshot/);
    expect(await rows(fx.tenantId, NEXT)).toHaveLength(0); // preview writes nothing

    expect(await bal.openLeaveYear(fx.hr, NEXT, db())).toEqual({ created: 8, skippedExisting: 0 });
    const made = await rows(fx.tenantId, NEXT);
    expect(made).toHaveLength(8);
    const get = (emp: string, type: string) => made.find((r) => r.employeeId === emp && r.leaveTypeId === type)!;
    expect(Number(get(e1, fx.ann.id).carried)).toBe(5);
    expect(Number(get(e2, fx.ann.id).carried)).toBe(2.5);
    expect(Number(get(e3, fx.ann.id).carried)).toBe(0);
    expect(Number(get(e4, fx.pro.id).carried)).toBe(0);
    expect(Number(get(e1, fx.ann.id).entitled)).toBe(14);
    expect(Number(get(e1, fx.pro.id).entitled)).toBe(10);
    expect(made.every((r) => Number(r.taken) === 0 && Number(r.adjusted) === 0)).toBe(true);
    expect(made.some((r) => r.leaveTypeId !== fx.ann.id && r.leaveTypeId !== fx.pro.id)).toBe(false); // inactive type skipped

    const [audit] = await asTenant(t.migratorDb, fx.tenantId, (tx) =>
      tx.select().from(auditLogs).where(and(eq(auditLogs.action, "leave_year.opened"), eq(auditLogs.entityId, String(NEXT)))),
    );
    expect(audit).toMatchObject({ entityType: "leave_year", actorUserId: fx.hr.userId });
    expect(audit!.after).toEqual({ year: NEXT, chunk: 0, created: 8, skippedExisting: 0, carryForwardTotal: 7.5 });
  });

  it("is idempotent: a re-run creates only missing rows and never overwrites adjusted, taken or carried", async () => {
    const fx = await mkTenant("Idem");
    const e1 = await mkEmployee(t, fx.tenantId, { joinedOn: "2020-01-01" });
    await seedPrev(fx, e1, fx.ann.id, { entitled: "14.0", taken: "10.0" });
    await bal.openLeaveYear(fx.hr, NEXT, db());
    const first = (await rows(fx.tenantId, NEXT)).find((r) => r.leaveTypeId === fx.ann.id)!;
    expect(Number(first.carried)).toBe(4);
    await asTenant(t.migratorDb, fx.tenantId, (tx) =>
      tx.update(leaveBalances).set({ adjusted: "3.0", taken: "1.5" }).where(eq(leaveBalances.id, first.id)),
    );
    // Opening again: nothing to create; a late joiner and a deleted balance are the only gaps.
    expect(await bal.openLeaveYear(fx.hr, NEXT, db())).toEqual({ created: 0, skippedExisting: 2 });
    const e2 = await mkEmployee(t, fx.tenantId, { joinedOn: "2021-01-01" });
    await asTenant(t.migratorDb, fx.tenantId, (tx) =>
      tx.delete(leaveBalances).where(and(eq(leaveBalances.employeeId, e1), eq(leaveBalances.leaveTypeId, fx.pro.id), eq(leaveBalances.year, NEXT))),
    );
    expect(await bal.previewLeaveYear(fx.hr, NEXT, db())).toMatchObject({ employees: 2, balancesToCreate: 3 });
    expect(await bal.openLeaveYear(fx.hr, NEXT, db())).toEqual({ created: 3, skippedExisting: 1 });
    expect(await bal.openLeaveYear(fx.hr, NEXT, db())).toEqual({ created: 0, skippedExisting: 4 });
    const after = (await rows(fx.tenantId, NEXT)).find((r) => r.id === first.id)!;
    expect([after.entitled, after.carried, after.adjusted, after.taken]).toEqual([first.entitled, first.carried, "3.0", "1.5"]);
    expect(await rows(fx.tenantId, NEXT)).toHaveLength(4);
    expect((await rows(fx.tenantId, NEXT)).filter((r) => r.employeeId === e2)).toHaveLength(2);
    // A re-run that creates nothing writes no audit row.
    const audits = await asTenant(t.migratorDb, fx.tenantId, (tx) =>
      tx.select().from(auditLogs).where(eq(auditLogs.action, "leave_year.opened")),
    );
    expect(audits).toHaveLength(2);
  });

  it("two concurrent opens create each balance once and both succeed", async () => {
    const fx = await mkTenant("Race");
    for (let i = 0; i < 6; i++) await mkEmployee(t, fx.tenantId, { joinedOn: "2020-01-01" });
    const results = await Promise.all([bal.openLeaveYear(fx.hr, NEXT, db()), bal.openLeaveYear(fx.hr, NEXT, db()), bal.openLeaveYear(fx.hr, NEXT, db())]);
    expect(results.reduce((n, r) => n + r.created, 0)).toBe(12);
    expect(await rows(fx.tenantId, NEXT)).toHaveLength(12);
  });

  it("opening the current year keeps balances HR already adjusted and balances created lazily", async () => {
    const fx = await mkTenant("Current");
    const e = await mkEmployee(t, fx.tenantId, { joinedOn: "2020-01-01" });
    await bal.adjustBalance(fx.hr, e, fx.ann.id, Y, 2, "Bonus day", db());
    const result = await bal.openLeaveYear(fx.hr, Y, db());
    expect(result).toEqual({ created: 1, skippedExisting: 1 });
    const mine = (await rows(fx.tenantId, Y)).find((r) => r.employeeId === e && r.leaveTypeId === fx.ann.id)!;
    expect(Number(mine.adjusted)).toBe(2);
  });

  it("opens in chunks: every employee gets balances across several transactions, with one audit row per chunk", async () => {
    const fx = await mkTenant("Chunks");
    for (let i = 0; i < 7; i++) await mkEmployee(t, fx.tenantId, { joinedOn: "2020-01-01" });
    expect(await bal.openLeaveYear(fx.hr, NEXT, db(), { chunkSize: 3 })).toEqual({ created: 14, skippedExisting: 0 });
    expect(await rows(fx.tenantId, NEXT)).toHaveLength(14);
    const audits = await asTenant(t.migratorDb, fx.tenantId, (tx) =>
      tx.select().from(auditLogs).where(eq(auditLogs.action, "leave_year.opened")),
    );
    expect(audits.map((a) => (a.after as { created: number }).created).sort()).toEqual([2, 6, 6]);
  });

  it("a failure between chunks keeps earlier chunks; re-running completes without duplicates; concurrent chunked opens are safe", async () => {
    const fx = await mkTenant("Partial");
    for (let i = 0; i < 7; i++) await mkEmployee(t, fx.tenantId, { joinedOn: "2020-01-01" });
    const boom = new Error("stop");
    const err = await rejection(
      bal.openLeaveYear(fx.hr, NEXT, db(), {
        chunkSize: 3,
        beforeChunk: (i) => {
          if (i === 2) throw boom;
        },
      }),
    );
    expect(err).toBe(boom);
    expect(await rows(fx.tenantId, NEXT)).toHaveLength(12); // two chunks of 3 employees x 2 types committed
    expect(await bal.openLeaveYear(fx.hr, NEXT, db(), { chunkSize: 3 })).toEqual({ created: 2, skippedExisting: 12 });
    expect(await rows(fx.tenantId, NEXT)).toHaveLength(14);

    const fx2 = await mkTenant("PartialRace");
    for (let i = 0; i < 6; i++) await mkEmployee(t, fx2.tenantId, { joinedOn: "2020-01-01" });
    const rs = await Promise.all([1, 2, 3].map(() => bal.openLeaveYear(fx2.hr, NEXT, db(), { chunkSize: 2 })));
    expect(rs.reduce((n, r) => n + r.created, 0)).toBe(12);
    expect(await rows(fx2.tenantId, NEXT)).toHaveLength(12);
  });

  it("carry-forward is carried by every creation path: a lazily created next-year balance has it, and opening does not add it twice", async () => {
    const fx = await mkTenant("LazyCarry");
    const e = await mkEmployee(t, fx.tenantId, { joinedOn: "2020-01-01" });
    await seedPrev(fx, e, fx.ann.id, { entitled: "14.0", taken: "6.0" }); // 8 left -> capped at 5
    // Lazy creation (as an apply in late December for early January would do) via the adjust path.
    await bal.adjustBalance(fx.hr, e, fx.ann.id, NEXT, 1, "Lazy creation", db());
    const lazy = (await rows(fx.tenantId, NEXT)).find((r) => r.leaveTypeId === fx.ann.id)!;
    expect([Number(lazy.carried), Number(lazy.adjusted)]).toEqual([5, 1]);
    expect(await bal.openLeaveYear(fx.hr, NEXT, db())).toEqual({ created: 1, skippedExisting: 1 });
    const after = (await rows(fx.tenantId, NEXT)).find((r) => r.id === lazy.id)!;
    expect([Number(after.carried), Number(after.adjusted)]).toEqual([5, 1]);
    // No prior-year row: nothing to carry.
    const e2 = await mkEmployee(t, fx.tenantId, { joinedOn: "2020-01-01" });
    await bal.adjustBalance(fx.hr, e2, fx.ann.id, NEXT, 1, "Lazy creation", db());
    expect(Number((await rows(fx.tenantId, NEXT)).find((r) => r.employeeId === e2 && r.leaveTypeId === fx.ann.id)!.carried)).toBe(0);
  });

  it("is exported from the module index", () => {
    expect(typeof hrm.openLeaveYear).toBe("function");
    expect(typeof hrm.previewLeaveYear).toBe("function");
    expect(typeof hrm.registerHrmEventHandlers).toBe("function");
  });
});
