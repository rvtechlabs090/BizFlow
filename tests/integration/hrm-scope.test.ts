import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { NotFoundError } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { branches, membershipRoles, memberships, rolePermissions, roles } from "@/modules/core/db/schema";
import { defaultContextCache } from "@/modules/core/tenancy/contextCache";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import { departments, employees } from "@/modules/hrm/db/schema";
import { getEmployee, listEmployees, updateEmployee } from "@/modules/hrm/service/employees";
import { completeLifecycleCase, startLifecycleCase } from "@/modules/hrm/service/lifecycle";
import { deleteDepartment, updateDepartment } from "@/modules/hrm/service/departments";
import { ctxFor } from "./helpers/ctx";
import { mkDepartment, mkEmployee } from "./helpers/hrmFixtures";
import { addMember, mkUser, provision, roleIdByKey } from "./helpers/membersFixture";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";

const R = "hrm.employee.read";

describe("hrm department/branch scope via the context enricher", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 8 });
    await seedCatalogs(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  const newTenant = async () => (await provision(t, `Biz ${newId()}`)).tenantId;
  const emp = (tenantId: string, over: Partial<typeof employees.$inferInsert> = {}) => mkEmployee(t, tenantId, over);

  /** A login linked to `employeeId`, holding a custom role with `hrm.employee.read` at `scope`. */
  async function member(tenantId: string, scope: "department" | "branch" | "own", employeeId: string | null) {
    const userId = await mkUser(t, "scoped");
    const membershipId = newId();
    const roleId = newId();
    await asTenant(t.migratorDb, tenantId, async (tx) => {
      await tx.insert(memberships).values({ id: membershipId, tenantId, userId, status: "active", employeeId });
      await tx.insert(roles).values({ id: roleId, tenantId, key: `r_${roleId}`, name: "scoped" });
      await tx.insert(rolePermissions).values({ tenantId, roleId, permissionCode: R, scope });
      await tx.insert(membershipRoles).values({ tenantId, membershipId, roleId });
    });
    return userId;
  }
  const ctx = (userId: string, tenantId: string) => ctxFor(t, userId, tenantId, defaultContextCache);
  const names = async (c: Awaited<ReturnType<typeof ctx>>) =>
    (await listEmployees(c, { pageSize: 100 }, t.appDb)).rows.map((r) => r.fullName).sort();
  const setHead = (tenantId: string, deptId: string, headEmployeeId: string | null) =>
    asTenant(t.migratorDb, tenantId, (tx) => tx.update(departments).set({ headEmployeeId }).where(eq(departments.id, deptId)));

  async function org() {
    const tenantId = await newTenant();
    const sales = await mkDepartment(t, tenantId, { name: "Sales" });
    const north = await mkDepartment(t, tenantId, { name: "Sales-North", parentId: sales });
    const ops = await mkDepartment(t, tenantId, { name: "Ops" });
    const hr = await mkDepartment(t, tenantId, { name: "HR" });
    const mgr = await emp(tenantId, { fullName: "Mgr", departmentId: ops });
    await setHead(tenantId, sales, mgr);
    const e = async (fullName: string, departmentId: string | null) => emp(tenantId, { fullName, departmentId });
    const ids = {
      s: await e("InSales", sales),
      n: await e("InNorth", north),
      o: await e("InOps", ops),
      h: await e("InHr", hr),
      x: await e("NoDept", null),
    };
    return { tenantId, sales, north, ops, hr, mgr, ids };
  }

  it("a head sees own + headed + descendant departments only; others are 404", async () => {
    const { tenantId, mgr, ids } = await org();
    const c = await ctx(await member(tenantId, "department", mgr), tenantId);
    expect(c.employeeId).toBe(mgr);
    expect(await names(c)).toEqual(["InNorth", "InOps", "InSales", "Mgr"]);
    expect((await getEmployee(c, ids.n, t.appDb)).fullName).toBe("InNorth");
    for (const id of [ids.h, ids.x]) {
      expect(await rejection(getEmployee(c, id, t.appDb))).toBeInstanceOf(NotFoundError);
    }
  });

  it("moving the head changes the list on the next request (cache invalidated by the service)", async () => {
    const { tenantId, sales, mgr, ids } = await org();
    const userId = await member(tenantId, "department", mgr);
    expect(await names(await ctx(userId, tenantId))).toContain("InSales");
    const owner = await ownerCtx(tenantId);
    await updateDepartment(owner, sales, { headEmployeeId: ids.o }, t.appDb);
    expect(await names(await ctx(userId, tenantId))).toEqual(["InOps", "Mgr"]);
    // the new head sees Sales
    const newHead = await ctx(await member(tenantId, "department", ids.o), tenantId);
    expect(await names(newHead)).toEqual(["InNorth", "InOps", "InSales", "Mgr"]);
  });

  async function ownerCtx(tenantId: string) {
    const { userId } = await addMember(t, tenantId, ["owner"]);
    return ctxFor(t, userId, tenantId, defaultContextCache);
  }

  it("changing an employee's department takes effect on the next request", async () => {
    const { tenantId, hr, ids } = await org();
    const userId = await member(tenantId, "department", ids.o);
    expect(await names(await ctx(userId, tenantId))).toEqual(["InOps", "Mgr"]);
    await updateEmployee(await ownerCtx(tenantId), ids.o, { departmentId: hr }, {}, t.appDb);
    expect(await names(await ctx(userId, tenantId))).toEqual(["InHr", "InOps"]);
  });

  it("branch scope = the employee's own branch", async () => {
    const tenantId = await newTenant();
    const [b1, b2] = [newId(), newId()];
    await asTenant(t.migratorDb, tenantId, (tx) =>
      tx.insert(branches).values([
        { id: b1, tenantId, name: "Colombo" },
        { id: b2, tenantId, name: "Kandy" },
      ]),
    );
    const me = await emp(tenantId, { fullName: "Me", branchId: b1 });
    await emp(tenantId, { fullName: "Mate", branchId: b1 });
    await emp(tenantId, { fullName: "Far", branchId: b2 });
    await emp(tenantId, { fullName: "None", branchId: null });
    const c = await ctx(await member(tenantId, "branch", me), tenantId);
    expect(c.branchIds).toEqual([b1]);
    expect(await names(c)).toEqual(["Mate", "Me"]);
  });

  it("a member with no linked employee sees nothing at department/own scope", async () => {
    const { tenantId } = await org();
    for (const scope of ["department", "own"] as const) {
      const c = await ctx(await member(tenantId, scope, null), tenantId);
      expect(c.employeeId).toBeUndefined();
      expect(c.departmentIds).toEqual([]);
      expect(await names(c)).toEqual([]);
    }
  });

  it("an exited head loses department/branch scope through the real cache; own-scope access to the own record stays", async () => {
    const { tenantId, mgr, ids } = await org();
    const userId = await member(tenantId, "department", mgr);
    const ownUserId = await member(tenantId, "own", ids.o);
    const warm = await ctx(userId, tenantId);
    expect(warm.departmentIds).toHaveLength(3);
    expect(await names(warm)).toEqual(["InNorth", "InOps", "InSales", "Mgr"]);

    // exit through the real service, which invalidates the tenant cache
    const owner = await ownerCtx(tenantId);
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Colombo" }).format(new Date());
    const c = await startLifecycleCase(owner, mgr, { type: "resignation", lastWorkingDay: day, reason: "Moving" }, t.appDb);
    await completeLifecycleCase(owner, c.id, {}, t.appDb);

    const after = await ctx(userId, tenantId);
    expect(after.employeeId).toBe(mgr);
    expect(after.departmentIds).toEqual([]);
    expect(after.branchIds).toEqual([]);
    expect(await names(after)).toEqual([]);
    expect(await rejection(getEmployee(after, ids.n, t.appDb))).toBeInstanceOf(NotFoundError);
    expect((await getEmployee(await ctx(ownUserId, tenantId), ids.o, t.appDb)).fullName).toBe("InOps");

  });

  it("another tenant's departments never leak into the context, even with identical names", async () => {
    const a = await org();
    const b = await org(); // same department names in tenant B
    const c = await ctx(await member(a.tenantId, "department", a.mgr), a.tenantId);
    const bDepts = [b.sales, b.north, b.ops, b.hr];
    expect(c.departmentIds!.some((d) => bDepts.includes(d))).toBe(false);
    expect(new Set(c.departmentIds)).toEqual(new Set([a.sales, a.north, a.ops]));
    expect(await rejection(getEmployee(c, b.ids.s, t.appDb))).toBeInstanceOf(NotFoundError);
  });

  it("the department_manager template yields the expected list for a headed employee", async () => {
    const { tenantId, mgr } = await org();
    const { userId, membershipId } = await addMember(t, tenantId, ["department_manager"]);
    await asTenant(t.migratorDb, tenantId, (tx) =>
      tx.update(memberships).set({ employeeId: mgr }).where(eq(memberships.id, membershipId)),
    );
    expect(await roleIdByKey(t, tenantId, "department_manager")).toBeTruthy();
    const c = await ctx(userId, tenantId);
    expect(await names(c)).toEqual(["InNorth", "InOps", "InSales", "Mgr"]);
  });

  it("clearing a department's head refreshes the manager's scope on the next request", async () => {
    const { tenantId, sales, mgr } = await org();
    const userId = await member(tenantId, "department", mgr);
    expect((await ctx(userId, tenantId)).departmentIds).toContain(sales);
    await updateDepartment(await ownerCtx(tenantId), sales, { headEmployeeId: null }, t.appDb);
    const c = await ctx(userId, tenantId);
    expect(c.departmentIds).not.toContain(sales);
    expect(await names(c)).toEqual(["InOps", "Mgr"]);
  });

  it("re-parenting a department refreshes the head's scope on the next request", async () => {
    const { tenantId, sales, hr, mgr } = await org();
    const userId = await member(tenantId, "department", mgr);
    expect(await names(await ctx(userId, tenantId))).not.toContain("InHr");
    const owner = await ownerCtx(tenantId);
    await updateDepartment(owner, hr, { parentId: sales }, t.appDb);
    expect(await names(await ctx(userId, tenantId))).toContain("InHr");
    await updateDepartment(owner, hr, { parentId: null }, t.appDb); // clearing the parent also refreshes
    expect(await names(await ctx(userId, tenantId))).not.toContain("InHr");
  });

  it("deleting a department refreshes the head's scope on the next request", async () => {
    const { tenantId, sales, mgr } = await org();
    const empty = await mkDepartment(t, tenantId, { name: "Empty", parentId: sales });
    const userId = await member(tenantId, "department", mgr);
    expect((await ctx(userId, tenantId)).departmentIds).toContain(empty);
    await deleteDepartment(await ownerCtx(tenantId), empty, t.appDb);
    expect((await ctx(userId, tenantId)).departmentIds).not.toContain(empty);
  });

  it("changing an employee's branch refreshes branchIds on the next request", async () => {
    const tenantId = await newTenant();
    const [b1, b2] = [newId(), newId()];
    await asTenant(t.migratorDb, tenantId, (tx) =>
      tx.insert(branches).values([
        { id: b1, tenantId, name: "Colombo" },
        { id: b2, tenantId, name: "Kandy" },
      ]),
    );
    const me = await emp(tenantId, { fullName: "Me", branchId: b1 });
    await emp(tenantId, { fullName: "Far", branchId: b2 });
    const userId = await member(tenantId, "branch", me);
    expect(await names(await ctx(userId, tenantId))).toEqual(["Me"]);
    await updateEmployee(await ownerCtx(tenantId), me, { branchId: b2 }, {}, t.appDb);
    const c = await ctx(userId, tenantId);
    expect(c.branchIds).toEqual([b2]);
    expect(await names(c)).toEqual(["Far", "Me"]);
  });
});
