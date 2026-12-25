// Leave/holiday/approval schema guarantees (Phase 2B Task 2). Probes use the migrator handle inside
// a tenant context (FORCE RLS binds the owner too), like hrm-schema.test.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/lib/ids";
import { tenants, users } from "@/modules/core/db/schema";
import { findRlsProblems, rlsTables } from "@/modules/core/db/rls";
import { allPermissions, roleTemplates } from "@/modules/core";
import {
  approvalSteps,
  employees,
  holidays,
  hrmSettings,
  leaveBalances,
  leavePolicies,
  leaveRequests,
  leaveTypes,
} from "@/modules/hrm/db/schema";
import { asTenant, createTestDatabase, pgCode, pgConstraint, rejection, type TestDatabase } from "./helpers/db";

const FK_VIOLATION = "23503";
const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";

describe("hrm leave schema", () => {
  let t: TestDatabase;
  const A = newId();
  const B = newId();
  let n = 0;

  const inT = <T>(tenantId: string, fn: Parameters<typeof asTenant<T>>[2]) => asTenant(t.migratorDb, tenantId, fn);
  const mkEmp = async (tenantId: string) => {
    const id = newId();
    await inT(tenantId, (tx) =>
      tx.insert(employees).values({
        id,
        tenantId,
        employeeNo: `E-${++n}`,
        firstName: "A",
        lastName: "B",
        fullName: "A B",
        employmentType: "permanent",
        joinedOn: "2026-01-01",
      }),
    );
    return id;
  };
  const mkType = async (tenantId: string, over: Record<string, unknown> = {}) => {
    const id = newId();
    await inT(tenantId, (tx) =>
      tx.insert(leaveTypes).values({ id, tenantId, name: "Annual", code: `T${++n}`, ...over } as typeof leaveTypes.$inferInsert),
    );
    return id;
  };
  const req = (tenantId: string, employeeId: string, leaveTypeId: string, over: Record<string, unknown> = {}) =>
    inT(tenantId, (tx) =>
      tx.insert(leaveRequests).values({
        tenantId,
        employeeId,
        leaveTypeId,
        fromDate: "2026-03-02",
        toDate: "2026-03-03",
        days: "2.0",
        ...over,
      } as typeof leaveRequests.$inferInsert),
    );

  beforeAll(async () => {
    t = await createTestDatabase();
    await t.migratorDb.insert(tenants).values([
      { id: A, name: "A", status: "active" },
      { id: B, name: "B", status: "active" },
    ]);
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("every new table is in rlsTables and findRlsProblems is clean", async () => {
    for (const table of [
      "hrm_settings",
      "leave_types",
      "leave_policies",
      "leave_balances",
      "leave_requests",
      "holidays",
      "approval_steps",
    ]) {
      expect(rlsTables as readonly string[], table).toContain(table);
    }
    expect(await findRlsProblems(t.migratorDb)).toEqual([]);
  });

  it("a leave request cannot reference another tenant's employee or leave type", async () => {
    const empA = await mkEmp(A);
    const typeA = await mkType(A);
    const empB = await mkEmp(B);
    const typeB = await mkType(B);
    await req(A, empA, typeA);
    const e1 = await rejection(req(A, empB, typeA));
    expect(pgCode(e1)).toBe(FK_VIOLATION);
    expect(pgConstraint(e1)).toBe("leave_requests_employee_fk");
    const e2 = await rejection(req(A, empA, typeB));
    expect(pgCode(e2)).toBe(FK_VIOLATION);
    expect(pgConstraint(e2)).toBe("leave_requests_leave_type_fk");
    // balances and policies too
    const e3 = await rejection(
      inT(A, (tx) => tx.insert(leaveBalances).values({ tenantId: A, employeeId: empB, leaveTypeId: typeA, year: 2026 })),
    );
    expect(pgConstraint(e3)).toBe("leave_balances_employee_fk");
    const e4 = await rejection(inT(A, (tx) => tx.insert(leavePolicies).values({ tenantId: A, leaveTypeId: typeB, days: "5" })));
    expect(pgConstraint(e4)).toBe("leave_policies_leave_type_fk");
    const e5 = await rejection(
      inT(A, (tx) =>
        tx.insert(approvalSteps).values({
          tenantId: A,
          entityType: "leave_request",
          entityId: newId(),
          actorUserId: newId(),
          actorEmployeeId: empB,
          decision: "approved",
        }),
      ),
    );
    expect(pgCode(e5)).toBe(FK_VIOLATION);
  });

  it("leave_requests CHECKs", async () => {
    const emp = await mkEmp(A);
    const type = await mkType(A);
    const bad: Record<string, unknown>[] = [
      { fromDate: "2026-03-05", toDate: "2026-03-04" },
      { halfDayPart: "first", days: "0.5" }, // range, not a single day
      { halfDayPart: "middle", toDate: "2026-03-02", days: "0.5" },
      { days: "0" },
      { status: "done" },
      { reason: "x".repeat(501) },
    ];
    for (const over of bad) {
      expect(pgCode(await rejection(req(A, emp, type, over))), JSON.stringify(over)).toBe(CHECK_VIOLATION);
    }
    await req(A, emp, type, { fromDate: "2026-03-02", toDate: "2026-03-02", halfDayPart: "second", days: "0.5" });
  });

  it("leave_balances CHECKs and uniqueness", async () => {
    const emp = await mkEmp(A);
    const type = await mkType(A);
    const bal = (over: Record<string, unknown> = {}) =>
      inT(A, (tx) =>
        tx.insert(leaveBalances).values({ tenantId: A, employeeId: emp, leaveTypeId: type, year: 2026, ...over } as typeof leaveBalances.$inferInsert),
      );
    expect(pgCode(await rejection(bal({ entitled: "-1" })))).toBe(CHECK_VIOLATION);
    expect(pgCode(await rejection(bal({ year: 1999 })))).toBe(CHECK_VIOLATION);
    await bal({ adjusted: "-2.5" }); // adjusted may be negative
    expect(pgCode(await rejection(bal()))).toBe(UNIQUE_VIOLATION);
  });

  it("leave type code is unique per tenant case-insensitively and well formed", async () => {
    await mkType(A, { code: "CASUAL" });
    expect(pgCode(await rejection(mkType(A, { code: "casual" })))).toBe(UNIQUE_VIOLATION);
    await mkType(B, { code: "CASUAL" });
    expect(pgCode(await rejection(mkType(A, { code: "BAD CODE" })))).toBe(CHECK_VIOLATION);
    expect(pgCode(await rejection(mkType(A, { code: "X".repeat(21) })))).toBe(CHECK_VIOLATION);
    expect(pgCode(await rejection(mkType(A, { accrualMethod: "monthly" })))).toBe(CHECK_VIOLATION);
    expect(pgCode(await rejection(mkType(A, { annualDays: "-1" })))).toBe(CHECK_VIOLATION);
  });

  it("leave policy rules are unique treating a null employment type as one value", async () => {
    const type = await mkType(A);
    const pol = (over: Record<string, unknown> = {}) =>
      inT(A, (tx) => tx.insert(leavePolicies).values({ tenantId: A, leaveTypeId: type, days: "7", ...over } as typeof leavePolicies.$inferInsert));
    await pol();
    expect(pgCode(await rejection(pol()))).toBe(UNIQUE_VIOLATION);
    await pol({ employmentType: "contract" });
    expect(pgCode(await rejection(pol({ employmentType: "contract" })))).toBe(UNIQUE_VIOLATION);
    await pol({ minTenureMonths: 12 });
    expect(pgCode(await rejection(pol({ employmentType: "volunteer", minTenureMonths: 3 })))).toBe(CHECK_VIOLATION);
  });

  it("hrm_settings: weekly-off days must be ISO weekdays, one row per tenant, default Sat/Sun", async () => {
    const set = (tenantId: string, days?: number[]) =>
      inT(tenantId, (tx) => tx.insert(hrmSettings).values({ tenantId, ...(days ? { weeklyOffDays: days } : {}) }).returning());
    expect(pgCode(await rejection(set(A, [6, 8])))).toBe(CHECK_VIOLATION);
    const [row] = await set(A);
    expect(row!.weeklyOffDays).toEqual([6, 7]);
    expect(pgCode(await rejection(set(A)))).toBe(UNIQUE_VIOLATION);
    await set(B, []); // empty is allowed
  });

  it("holidays: unique per tenant by date and case-insensitive name; type checked", async () => {
    const hol = (tenantId: string, over: Record<string, unknown> = {}) =>
      inT(tenantId, (tx) =>
        tx.insert(holidays).values({ tenantId, holidayDate: "2026-02-04", name: "Independence Day", type: "public", ...over } as typeof holidays.$inferInsert),
      );
    await hol(A);
    expect(pgCode(await rejection(hol(A, { name: "independence day" })))).toBe(UNIQUE_VIOLATION);
    await hol(A, { name: "Other" });
    await hol(B);
    expect(pgCode(await rejection(hol(A, { holidayDate: "2026-02-05", type: "bank" })))).toBe(CHECK_VIOLATION);
  });

  it("approval_steps: entity type and decision are constrained", async () => {
    const userId = newId();
    await t.migratorDb.insert(users).values({ id: userId, email: "a@leave.test", name: "A" });
    const step = (over: Record<string, unknown>) =>
      inT(A, (tx) =>
        tx.insert(approvalSteps).values({
          tenantId: A,
          entityType: "leave_request",
          entityId: newId(),
          actorUserId: userId,
          decision: "approved",
          ...over,
        } as typeof approvalSteps.$inferInsert),
      );
    await step({});
    expect(pgCode(await rejection(step({ entityType: "expense" })))).toBe(CHECK_VIOLATION);
    expect(pgCode(await rejection(step({ decision: "maybe" })))).toBe(CHECK_VIOLATION);
    expect(pgCode(await rejection(step({ actorUserId: newId() })))).toBe(FK_VIOLATION);
  });

  describe("permissions and role templates", () => {
    const grants = (key: string) => new Map(roleTemplates.find((r) => r.key === key)!.permissions.map((g) => [g.code, g.scope]));
    const leaveCodes = [
      "hrm.leave.apply",
      "hrm.leave.read",
      "hrm.leave.approve",
      "hrm.leave.manage",
      "hrm.leave.type.manage",
      "hrm.holiday.read",
      "hrm.holiday.manage",
      "hrm.report.read",
    ];

    it("the 8 codes exist in module hrm and only read/approve/manage/report.read are scoped", () => {
      for (const code of leaveCodes) expect(allPermissions.find((p) => p.code === code)?.moduleCode, code).toBe("hrm");
      const scoped = allPermissions.filter((p) => leaveCodes.includes(p.code) && p.supportsScope).map((p) => p.code);
      expect(scoped.sort()).toEqual(["hrm.leave.approve", "hrm.leave.manage", "hrm.leave.read", "hrm.report.read"]);
    });

    it("employee: apply, read at own, holiday.read; no approve", () => {
      const g = grants("employee");
      expect(g.get("hrm.leave.apply")).toBe("all");
      expect(g.get("hrm.leave.read")).toBe("own");
      expect(g.get("hrm.holiday.read")).toBe("all");
      expect(g.has("hrm.leave.approve")).toBe(false);
      expect(g.has("hrm.leave.manage")).toBe(false);
    });

    it("department_manager: read/approve/report.read at department", () => {
      const g = grants("department_manager");
      for (const c of ["hrm.leave.read", "hrm.leave.approve", "hrm.report.read"]) expect(g.get(c), c).toBe("department");
      expect(g.get("hrm.leave.apply")).toBe("all");
      expect(g.has("hrm.leave.manage")).toBe(false);
    });

    it("hr_manager, owner and business_admin hold all eight", () => {
      for (const key of ["hr_manager", "owner", "business_admin"]) {
        const g = grants(key);
        for (const c of leaveCodes) expect(g.get(c), `${key} ${c}`).toBe("all");
      }
    });
  });
});
