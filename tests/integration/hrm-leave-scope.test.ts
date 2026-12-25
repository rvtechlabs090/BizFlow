import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { branches } from "@/modules/core/db/schema";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import { employees } from "@/modules/hrm/db/schema";
import type { RequestContext } from "@/modules/core/tenancy/context";
import * as leave from "@/modules/hrm/service/leave";
import * as bal from "@/modules/hrm/service/leaveBalances";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";
import { ctxFor, provisionWithOwner } from "./helpers/ctx";
import { ctxWithHrm, mkDepartment, mkEmployee } from "./helpers/hrmFixtures";
import { addDays, mkLeaveTypes, mondays, today } from "./helpers/leaveFixtures";

let t: TestDatabase;
const db = () => t.appDb;
const code = (e: unknown) => (e as { code?: string }).code;

describe("hrm leave approval scope and self-approval", () => {
  let tenantId: string;
  let types: Awaited<ReturnType<typeof mkLeaveTypes>>;
  let sales: string, north: string, ops: string, branch: string;
  let managerId: string;
  let manager: RequestContext; // department manager of sales (+ north below it)
  let hrId: string;
  let hr: RequestContext; // all scopes
  let tenantB: { tenantId: string; hr: RequestContext; typeId: string };

  const EMP = { "hrm.leave.apply": "all", "hrm.leave.read": "own" } as const;
  const emp = async (departmentId: string | null, over: Parameters<typeof mkEmployee>[2] = {}) => {
    const id = await mkEmployee(t, tenantId, { departmentId, ...over });
    return { id, ctx: await ctxWithHrm(t, tenantId, EMP, { employeeId: id }) };
  };
  const apply = (ctx: RequestContext, week = 0, typeId = types.unpaid.id) => {
    const m = mondays(week + 1)[week]!;
    return leave.applyLeave(ctx, { leaveTypeId: typeId, fromDate: m, toDate: addDays(m, 1) }, db());
  };

  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 8 });
    await seedCatalogs(t.migratorDb);
    const a = await provisionWithOwner(t, "Acme", "starter");
    tenantId = a.tenantId;
    const owner = await ctxFor(t, a.ownerUserId, tenantId);
    types = await mkLeaveTypes(owner, db());
    branch = newId();
    await asTenant(t.migratorDb, tenantId, (tx) => tx.insert(branches).values({ id: branch, tenantId, name: "Kandy" }));
    managerId = newId();
    sales = await mkDepartment(t, tenantId, { name: "Sales" });
    north = await mkDepartment(t, tenantId, { name: "North", parentId: sales });
    ops = await mkDepartment(t, tenantId, { name: "Ops" });
    await mkEmployee(t, tenantId, { id: managerId, departmentId: sales });
    manager = await ctxWithHrm(
      t,
      tenantId,
      { "hrm.leave.apply": "all", "hrm.leave.read": "department", "hrm.leave.approve": "department" },
      { employeeId: managerId, departmentIds: [sales, north] },
    );
    hrId = await mkEmployee(t, tenantId, { departmentId: ops });
    hr = await ctxWithHrm(
      t,
      tenantId,
      { "hrm.leave.apply": "all", "hrm.leave.read": "all", "hrm.leave.approve": "all", "hrm.leave.manage": "all" },
      { employeeId: hrId },
    );
    const b = await provisionWithOwner(t, "Beta", "starter");
    const ownerB = await ctxFor(t, b.ownerUserId, b.tenantId);
    const typesB = await mkLeaveTypes(ownerB, db());
    tenantB = {
      tenantId: b.tenantId,
      typeId: typesB.unpaid.id,
      hr: await ctxWithHrm(t, b.tenantId, ["hrm.leave.apply", "hrm.leave.read", "hrm.leave.approve", "hrm.leave.manage"]),
    };
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("a department manager approves requests of their department and sub-departments", async () => {
    const s = await emp(sales);
    const n = await emp(north);
    const r1 = await apply(s.ctx);
    const r2 = await apply(n.ctx);
    const pending = (await leave.listPendingApprovals(manager, db())).map((r) => r.id);
    expect(pending).toEqual(expect.arrayContaining([r1.id, r2.id]));
    expect((await leave.decideLeave(manager, r1.id, { decision: "approve" }, db())).status).toBe("approved");
    expect((await leave.decideLeave(manager, r2.id, { decision: "reject", note: "Peak" }, db())).status).toBe("rejected");
    expect((await leave.getLeaveRequest(manager, r1.id, db())).history).toHaveLength(2);
    expect((await bal.getEmployeeBalances(manager, s.id, undefined, db())).length).toBeGreaterThan(0);
  });

  it("another department's request is not found for the manager: decide, get, cancel, balances, lists", async () => {
    const o = await emp(ops);
    const r = await apply(o.ctx);
    for (const decision of ["approve", "reject"] as const) {
      expect(await rejection(leave.decideLeave(manager, r.id, { decision, note: "Not now" }, db()))).toBeInstanceOf(NotFoundError);
    }
    expect(await rejection(leave.getLeaveRequest(manager, r.id, db()))).toBeInstanceOf(NotFoundError);
    expect(await rejection(leave.cancelLeave(manager, r.id, {}, db()))).toBeInstanceOf(NotFoundError);
    expect(await rejection(bal.getEmployeeBalances(manager, o.id, undefined, db()))).toBeInstanceOf(NotFoundError);
    expect((await leave.listPendingApprovals(manager, db())).some((x) => x.id === r.id)).toBe(false);
    const listed = await leave.listLeaveRequests(manager, {}, db());
    expect(listed.rows.some((x) => x.id === r.id)).toBe(false);
    expect((await leave.listLeaveRequests(manager, { departmentId: ops }, db())).total).toBe(0);
    expect((await leave.getLeaveRequest(o.ctx, r.id, db())).status).toBe("pending");
  });

  it("nobody approves or rejects their own request, at any scope; another approver can", async () => {
    const own = await apply(manager, 1);
    for (const decision of ["approve", "reject"] as const) {
      const e = await rejection(leave.decideLeave(manager, own.id, { decision, note: "Not now" }, db()));
      expect(e).toBeInstanceOf(ForbiddenError);
      expect(code(e)).toBe("SELF_APPROVAL");
    }
    expect((await leave.listPendingApprovals(manager, db())).some((x) => x.id === own.id)).toBe(false);

    const hrOwn = await apply(hr, 2);
    expect(code(await rejection(leave.decideLeave(hr, hrOwn.id, { decision: "approve" }, db())))).toBe("SELF_APPROVAL");
    expect(code(await rejection(leave.decideLeave(hr, hrOwn.id, { decision: "reject", note: "Not now" }, db())))).toBe("SELF_APPROVAL");
    expect((await leave.listPendingApprovals(hr, db())).some((x) => x.id === hrOwn.id)).toBe(false);

    for (const scope of ["own", "branch", "department", "all"] as const) {
      const e2 = await emp(sales, { branchId: branch });
      const c = await ctxWithHrm(
        t,
        tenantId,
        { "hrm.leave.apply": "all", "hrm.leave.approve": scope },
        { employeeId: e2.id, departmentIds: [sales], branchIds: [branch] },
      );
      const r = await apply(c);
      expect(code(await rejection(leave.decideLeave(c, r.id, { decision: "approve" }, db())))).toBe("SELF_APPROVAL");
    }

    expect((await leave.decideLeave(hr, own.id, { decision: "approve" }, db())).status).toBe("approved");
    // and the manager may still cancel their own approved future leave
    expect((await leave.cancelLeave(manager, own.id, {}, db())).status).toBe("cancelled");
  });

  it("an employee without hrm.leave.approve cannot decide or list approvals", async () => {
    const s = await emp(sales);
    const colleague = await emp(sales);
    const r = await apply(s.ctx);
    const e = await rejection(leave.decideLeave(colleague.ctx, r.id, { decision: "approve" }, db()));
    expect(e).toBeInstanceOf(ForbiddenError);
    expect(code(e)).toBe("PERMISSION_DENIED");
    expect(await rejection(leave.listPendingApprovals(colleague.ctx, db()))).toBeInstanceOf(ForbiddenError);
    // a manager who can read (but not manage) a request cannot cancel it
    const m = await rejection(leave.cancelLeave(manager, r.id, {}, db()));
    expect(code(m)).toBe("PERMISSION_DENIED");
  });

  it("scope is evaluated at decision time: after a department transfer the old manager gets 404, the new one decides", async () => {
    const s = await emp(sales);
    const r = await apply(s.ctx);
    await asTenant(t.migratorDb, tenantId, (tx) => tx.update(employees).set({ departmentId: ops }).where(eq(employees.id, s.id)));
    expect(await rejection(leave.decideLeave(manager, r.id, { decision: "approve" }, db()))).toBeInstanceOf(NotFoundError);
    expect(await rejection(leave.getLeaveRequest(manager, r.id, db()))).toBeInstanceOf(NotFoundError);
    expect((await leave.listPendingApprovals(manager, db())).some((x) => x.id === r.id)).toBe(false);
    const opsManagerId = await mkEmployee(t, tenantId, { departmentId: ops });
    const opsManager = await ctxWithHrm(t, tenantId, { "hrm.leave.approve": "department" }, { employeeId: opsManagerId, departmentIds: [ops] });
    expect((await leave.listPendingApprovals(opsManager, db())).some((x) => x.id === r.id)).toBe(true);
    expect((await leave.decideLeave(opsManager, r.id, { decision: "approve" }, db())).status).toBe("approved");
  });

  it("listPendingApprovals for a login without an employee record: all scope sees everything, department scope nothing", async () => {
    const s = await emp(sales);
    const r = await apply(s.ctx, 4);
    const allNoEmp = await ctxWithHrm(t, tenantId, { "hrm.leave.approve": "all" });
    const deptNoEmp = await ctxWithHrm(t, tenantId, { "hrm.leave.approve": "department" });
    const all = await leave.listPendingApprovals(allNoEmp, db());
    expect(all.some((x) => x.id === r.id)).toBe(true);
    expect(await leave.listPendingApprovals(deptNoEmp, db())).toEqual([]);
    expect(await rejection(leave.decideLeave(deptNoEmp, r.id, { decision: "approve" }, db()))).toBeInstanceOf(NotFoundError);
  });

  it("branch-scoped approvers decide only their branch", async () => {
    const inBranch = await emp(ops, { branchId: branch });
    const outside = await emp(ops);
    const approverId = await mkEmployee(t, tenantId, { departmentId: ops, branchId: branch });
    const approver = await ctxWithHrm(t, tenantId, { "hrm.leave.approve": "branch" }, { employeeId: approverId, branchIds: [branch] });
    const r1 = await apply(inBranch.ctx);
    const r2 = await apply(outside.ctx);
    expect((await leave.decideLeave(approver, r1.id, { decision: "approve" }, db())).status).toBe("approved");
    expect(await rejection(leave.decideLeave(approver, r2.id, { decision: "approve" }, db()))).toBeInstanceOf(NotFoundError);
  });

  it("department-scoped manage applies/cancels/adjusts only inside the department", async () => {
    const deptHr = await ctxWithHrm(
      t,
      tenantId,
      { "hrm.leave.manage": "department", "hrm.leave.read": "department" },
      { departmentIds: [sales] },
    );
    const s = await emp(sales);
    const o = await emp(ops);
    const m = mondays(1)[0]!;
    const r = await leave.applyLeave(deptHr, { employeeId: s.id, leaveTypeId: types.unpaid.id, fromDate: m, toDate: m }, db());
    expect((await leave.cancelLeave(deptHr, r.id, {}, db())).status).toBe("cancelled");
    expect(
      await rejection(leave.applyLeave(deptHr, { employeeId: o.id, leaveTypeId: types.unpaid.id, fromDate: m, toDate: m }, db())),
    ).toBeInstanceOf(NotFoundError);
    const year = Number(today().slice(0, 4));
    expect(await rejection(bal.adjustBalance(deptHr, o.id, types.annual.id, year, 1, "n", db()))).toBeInstanceOf(NotFoundError);
    expect((await bal.adjustBalance(deptHr, s.id, types.annual.id, year, 1, "n", db())).adjusted).toBe(1);
    const ro = await apply(o.ctx);
    expect(await rejection(leave.cancelLeave(deptHr, ro.id, {}, db()))).toBeInstanceOf(NotFoundError);
  });

  it("another tenant's ids are not found everywhere", async () => {
    const s = await emp(sales);
    const r = await apply(s.ctx, 3);
    const B = tenantB.hr;
    expect(await rejection(leave.decideLeave(B, r.id, { decision: "approve" }, db()))).toBeInstanceOf(NotFoundError);
    expect(await rejection(leave.cancelLeave(B, r.id, {}, db()))).toBeInstanceOf(NotFoundError);
    expect(await rejection(leave.getLeaveRequest(B, r.id, db()))).toBeInstanceOf(NotFoundError);
    expect(await rejection(bal.getEmployeeBalances(B, s.id, undefined, db()))).toBeInstanceOf(NotFoundError);
    expect(await rejection(bal.adjustBalance(B, s.id, tenantB.typeId, 2027, 1, "n", db()))).toBeInstanceOf(NotFoundError);
    const m = mondays(1)[0]!;
    expect(
      await rejection(leave.applyLeave(B, { employeeId: s.id, leaveTypeId: tenantB.typeId, fromDate: m, toDate: m }, db())),
    ).toBeInstanceOf(NotFoundError);
    expect(
      await rejection(leave.applyLeave(hr, { employeeId: s.id, leaveTypeId: tenantB.typeId, fromDate: m, toDate: m }, db())),
    ).toBeInstanceOf(NotFoundError);
    expect((await leave.listLeaveRequests(B, {}, db())).rows.some((x) => x.id === r.id)).toBe(false);
    expect((await leave.listPendingApprovals(B, db())).some((x) => x.id === r.id)).toBe(false);
    expect((await leave.getLeaveRequest(hr, r.id, db())).status).toBe("pending");
  });
});
