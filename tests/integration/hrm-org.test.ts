import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { auditLogs, branches, tenantModules } from "@/modules/core/db/schema";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import type { RequestContext } from "@/modules/core/tenancy/context";
import { departments, employees } from "@/modules/hrm/db/schema";
import * as dept from "@/modules/hrm/service/departments";
import * as desig from "@/modules/hrm/service/designations";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";
import { ctxFor, ctxWithPermissions, provisionWithOwner } from "./helpers/ctx";

let t: TestDatabase;
const listDepartments = (c: RequestContext) => dept.listDepartments(c, t.appDb);
const createDepartment = (c: RequestContext, i: unknown) => dept.createDepartment(c, i, t.appDb);
const updateDepartment = (c: RequestContext, id: string, i: unknown) => dept.updateDepartment(c, id, i, t.appDb);
const deleteDepartment = (c: RequestContext, id: string) => dept.deleteDepartment(c, id, t.appDb);
const listDesignations = (c: RequestContext) => desig.listDesignations(c, t.appDb);
const createDesignation = (c: RequestContext, i: unknown) => desig.createDesignation(c, i, t.appDb);
const updateDesignation = (c: RequestContext, id: string, i: unknown) => desig.updateDesignation(c, id, i, t.appDb);
const deleteDesignation = (c: RequestContext, id: string) => desig.deleteDesignation(c, id, t.appDb);

describe("hrm departments and designations", () => {
  let a: Awaited<ReturnType<typeof provisionWithOwner>>;
  let b: Awaited<ReturnType<typeof provisionWithOwner>>;
  let ctxA: RequestContext;
  let ctxB: RequestContext;
  let n = 0;

  const audits = (tenantId: string, action: string, entityId: string) =>
    asTenant(t.migratorDb, tenantId, (tx) =>
      tx
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.action, action), eq(auditLogs.entityId, entityId))),
    );
  const addEmployee = async (tenantId: string, over: Record<string, unknown> = {}) => {
    const id = newId();
    await asTenant(t.migratorDb, tenantId, (tx) =>
      tx.insert(employees).values({
        id,
        tenantId,
        employeeNo: `EMP-${++n}`,
        firstName: "Ann",
        lastName: "Lee",
        fullName: "Ann Lee",
        employmentType: "permanent",
        joinedOn: "2026-01-01",
        ...over,
      } as typeof employees.$inferInsert),
    );
    return id;
  };
  const addBranch = async (tenantId: string) => {
    const id = newId();
    await asTenant(t.migratorDb, tenantId, (tx) => tx.insert(branches).values({ id, tenantId, name: `Br ${id}` }));
    return id;
  };

  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 8 });
    await seedCatalogs(t.migratorDb);
    a = await provisionWithOwner(t, "Acme", "starter");
    b = await provisionWithOwner(t, "Beta", "starter");
    ctxA = await ctxFor(t, a.ownerUserId, a.tenantId);
    ctxB = await ctxFor(t, b.ownerUserId, b.tenantId);
  });
  afterAll(async () => {
    await t?.drop();
  });

  describe("departments", () => {
    it("creates, lists, updates and deletes with audit rows", async () => {
      const head = await addEmployee(a.tenantId, { fullName: "Hana Head" });
      const branchId = await addBranch(a.tenantId);
      const d = await createDepartment(ctxA, { name: "  Finance ", code: "FIN", headEmployeeId: head, branchId });
      expect(d).toMatchObject({ name: "Finance", code: "FIN", headName: "Hana Head", branchId, employeeCount: 0 });
      expect(await listDepartments(ctxA)).toEqual([expect.objectContaining({ id: d.id })]);
      const u = await updateDepartment(ctxA, d.id, { name: "Finance and Accounts", code: null });
      expect(u).toMatchObject({ name: "Finance and Accounts", code: null });
      await deleteDepartment(ctxA, d.id);
      expect(await listDepartments(ctxA)).toEqual([]);
      const [c] = await audits(a.tenantId, "department.created", d.id);
      expect(c).toMatchObject({ entityType: "department", entityId: d.id });
      const [up] = await audits(a.tenantId, "department.updated", d.id);
      expect(up!.before).toMatchObject({ name: "Finance" });
      expect(up!.after).toMatchObject({ name: "Finance and Accounts" });
      expect((await audits(a.tenantId, "department.deleted", d.id)).length).toBe(1);
    });

    it("rejects duplicate names case-insensitively (create and update)", async () => {
      await createDepartment(ctxA, { name: "Sales" });
      const e = await rejection(createDepartment(ctxA, { name: "SALES" }));
      expect(e).toBeInstanceOf(ConflictError);
      expect((e as ConflictError).code).toBe("DEPARTMENT_NAME_TAKEN");
      const other = await createDepartment(ctxA, { name: "Support" });
      expect(await rejection(updateDepartment(ctxA, other.id, { name: "sales" }))).toMatchObject({ code: "DEPARTMENT_NAME_TAKEN" });
      await updateDepartment(ctxA, other.id, { name: "SUPPORT" }); // own name, new case: fine
      // same name in another tenant is fine
      await createDepartment(ctxB, { name: "Sales" });
    });

    it("permission matrix and module gate", async () => {
      const reader = await ctxWithPermissions(t, a.tenantId, ["hrm.department.read"]);
      await listDepartments(reader);
      expect(await rejection(createDepartment(reader, { name: "Nope" }))).toBeInstanceOf(ForbiddenError);
      const manager = await ctxWithPermissions(t, a.tenantId, ["hrm.department.manage"]);
      expect(await rejection(listDepartments(manager))).toBeInstanceOf(ForbiddenError);
      const none = await ctxWithPermissions(t, a.tenantId, ["core.dashboard.read"]);
      expect(await rejection(listDepartments(none))).toMatchObject({ code: "PERMISSION_DENIED" });

      const c = await provisionWithOwner(t, "NoHrm", "starter");
      await asTenant(t.migratorDb, c.tenantId, (tx) =>
        tx.update(tenantModules).set({ enabled: false }).where(eq(tenantModules.moduleCode, "hrm")),
      );
      const ctxC = await ctxFor(t, c.ownerUserId, c.tenantId);
      expect(await rejection(listDepartments(ctxC))).toMatchObject({ code: "MODULE_DISABLED" });
      expect(await rejection(createDepartment(ctxC, { name: "X1" }))).toMatchObject({ code: "MODULE_DISABLED" });
    });

    it("rejects cross-tenant parent, head and branch ids", async () => {
      const foreignDept = await createDepartment(ctxB, { name: "Foreign" });
      const foreignEmp = await addEmployee(b.tenantId);
      const foreignBranch = await addBranch(b.tenantId);
      expect(await rejection(createDepartment(ctxA, { name: "X-par", parentId: foreignDept.id }))).toBeInstanceOf(NotFoundError);
      expect(await rejection(createDepartment(ctxA, { name: "X-head", headEmployeeId: foreignEmp }))).toBeInstanceOf(ValidationError);
      expect(await rejection(createDepartment(ctxA, { name: "X-br", branchId: foreignBranch }))).toBeInstanceOf(NotFoundError);
      const mine = await createDepartment(ctxA, { name: "Mine-x" });
      expect(await rejection(updateDepartment(ctxA, foreignDept.id, { name: "Hijack" }))).toBeInstanceOf(NotFoundError);
      expect(await rejection(updateDepartment(ctxA, mine.id, { parentId: foreignDept.id }))).toBeInstanceOf(NotFoundError);
      expect(await rejection(deleteDepartment(ctxA, foreignDept.id))).toBeInstanceOf(NotFoundError);
    });

    it("head must be an active or on-notice employee", async () => {
      const gone = await addEmployee(a.tenantId, { status: "resigned", leftOn: "2026-02-01" });
      expect(await rejection(createDepartment(ctxA, { name: "Gone head", headEmployeeId: gone }))).toBeInstanceOf(ValidationError);
      const onNotice = await addEmployee(a.tenantId, { status: "on_notice" });
      await createDepartment(ctxA, { name: "Notice head", headEmployeeId: onNotice });
      expect(await dept.listDepartmentHeadOptions(ctxA, t.appDb)).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: onNotice })]),
      );
    });

    it("prevents cycles", async () => {
      const A1 = await createDepartment(ctxA, { name: "Cyc A" });
      const B1 = await createDepartment(ctxA, { name: "Cyc B", parentId: A1.id });
      const C1 = await createDepartment(ctxA, { name: "Cyc C", parentId: B1.id });
      expect(await rejection(updateDepartment(ctxA, A1.id, { parentId: C1.id }))).toMatchObject({ code: "DEPARTMENT_CYCLE" });
      expect(await rejection(updateDepartment(ctxA, A1.id, { parentId: A1.id }))).toMatchObject({ code: "DEPARTMENT_CYCLE" });
      await updateDepartment(ctxA, C1.id, { parentId: null }); // legal moves still work
    });

    it("two concurrent updates that would together form a cycle leave the tree acyclic", async () => {
      for (let round = 0; round < 5; round++) {
        const X = await createDepartment(ctxA, { name: `Race X${round}` });
        const Y = await createDepartment(ctxA, { name: `Race Y${round}` });
        const res = await Promise.allSettled([
          updateDepartment(ctxA, X.id, { parentId: Y.id }),
          updateDepartment(ctxA, Y.id, { parentId: X.id }),
        ]);
        expect(res.filter((r) => r.status === "fulfilled").length).toBe(1);
        const rejected = res.find((r) => r.status === "rejected") as PromiseRejectedResult;
        expect(rejected.reason).toMatchObject({ code: "DEPARTMENT_CYCLE" });
        const rows = await asTenant(t.migratorDb, a.tenantId, (tx) => tx.select().from(departments));
        const px = rows.find((r) => r.id === X.id)!.parentId;
        const py = rows.find((r) => r.id === Y.id)!.parentId;
        expect(px === Y.id && py === X.id).toBe(false);
      }
    });

    it("an unchanged head or branch skips re-validation (a since-exited head does not block other edits)", async () => {
      const head = await addEmployee(a.tenantId, { fullName: "Soon Gone" });
      const branchId = await addBranch(a.tenantId);
      const d = await createDepartment(ctxA, { name: "Skip Recheck", headEmployeeId: head, branchId });
      await asTenant(t.migratorDb, a.tenantId, (tx) =>
        tx.update(employees).set({ status: "resigned", leftOn: "2026-02-01" }).where(eq(employees.id, head)),
      );
      const u = await updateDepartment(ctxA, d.id, { name: "Skip Recheck 2", headEmployeeId: head, branchId });
      expect(u).toMatchObject({ name: "Skip Recheck 2", headEmployeeId: head, branchId });
      // choosing the exited employee as head of ANOTHER department is still validated
      const other = await createDepartment(ctxA, { name: "Skip Other" });
      expect(await rejection(updateDepartment(ctxA, other.id, { headEmployeeId: head }))).toBeInstanceOf(ValidationError);
    });

    it("malformed ids are NotFound, not a database error", async () => {
      expect(await rejection(updateDepartment(ctxA, "not-a-uuid", { name: "X" }))).toBeInstanceOf(NotFoundError);
      expect(await rejection(deleteDepartment(ctxA, "not-a-uuid"))).toBeInstanceOf(NotFoundError);
      expect(await rejection(updateDesignation(ctxA, "not-a-uuid", { title: "X" }))).toBeInstanceOf(NotFoundError);
      expect(await rejection(deleteDesignation(ctxA, "not-a-uuid"))).toBeInstanceOf(NotFoundError);
    });

    it("delete is blocked by children or employees", async () => {
      const parent = await createDepartment(ctxA, { name: "Has kids" });
      const kid = await createDepartment(ctxA, { name: "Kid", parentId: parent.id });
      expect(await rejection(deleteDepartment(ctxA, parent.id))).toMatchObject({ code: "DEPARTMENT_NOT_EMPTY" });
      const eid = await addEmployee(a.tenantId, { departmentId: kid.id });
      expect(await rejection(deleteDepartment(ctxA, kid.id))).toMatchObject({ code: "DEPARTMENT_NOT_EMPTY" });
      expect((await listDepartments(ctxA)).find((d) => d.id === kid.id)!.employeeCount).toBe(1);
      await asTenant(t.migratorDb, a.tenantId, (tx) => tx.update(employees).set({ departmentId: null }).where(eq(employees.id, eid)));
      await deleteDepartment(ctxA, kid.id);
      await deleteDepartment(ctxA, parent.id);
    });

    it("has no plan limit on departments", async () => {
      for (let i = 0; i < 12; i++) await createDepartment(ctxA, { name: `Bulk ${i}` });
    });

    it("rejects unknown keys and bad codes", async () => {
      expect(await rejection(createDepartment(ctxA, { name: "Valid", tenantId: b.tenantId }))).toBeInstanceOf(ValidationError);
      expect(await rejection(createDepartment(ctxA, { name: "Valid", code: "bad code" }))).toBeInstanceOf(ValidationError);
    });
  });

  describe("designations", () => {
    it("CRUD with audit and employee counts", async () => {
      const d = await createDesignation(ctxA, { title: " Accountant ", level: 3 });
      expect(d).toMatchObject({ title: "Accountant", level: 3, reportsToDesignationId: null, employeeCount: 0 });
      const boss = await createDesignation(ctxA, { title: "Finance Manager", level: 5 });
      const u = await updateDesignation(ctxA, d.id, { reportsToDesignationId: boss.id, level: null });
      expect(u).toMatchObject({ reportsToDesignationId: boss.id, level: null });
      expect((await listDesignations(ctxA)).map((x) => x.title)).toEqual(["Accountant", "Finance Manager"]);
      await addEmployee(a.tenantId, { designationId: d.id });
      expect((await listDesignations(ctxA)).find((x) => x.id === d.id)!.employeeCount).toBe(1);
      expect((await audits(a.tenantId, "designation.created", d.id)).length).toBe(1);
      expect((await audits(a.tenantId, "designation.created", boss.id)).length).toBe(1);
      const [up] = await audits(a.tenantId, "designation.updated", d.id);
      expect(up!.after).toMatchObject({ reportsToDesignationId: boss.id });
    });

    it("duplicate titles case-insensitively, cross-tenant ids, permissions", async () => {
      await createDesignation(ctxA, { title: "Clerk" });
      expect(await rejection(createDesignation(ctxA, { title: "CLERK" }))).toMatchObject({ code: "DESIGNATION_TITLE_TAKEN" });
      await createDesignation(ctxB, { title: "Clerk" });
      const foreign = await createDesignation(ctxB, { title: "Foreign boss" });
      expect(await rejection(createDesignation(ctxA, { title: "Spy", reportsToDesignationId: foreign.id }))).toBeInstanceOf(NotFoundError);
      expect(await rejection(updateDesignation(ctxA, foreign.id, { title: "Hijack" }))).toBeInstanceOf(NotFoundError);
      const reader = await ctxWithPermissions(t, a.tenantId, ["hrm.designation.read"]);
      await listDesignations(reader);
      expect(await rejection(createDesignation(reader, { title: "Nope" }))).toBeInstanceOf(ForbiddenError);
    });

    it("guards reporting cycles", async () => {
      const x = await createDesignation(ctxA, { title: "Cy X" });
      const y = await createDesignation(ctxA, { title: "Cy Y", reportsToDesignationId: x.id });
      expect(await rejection(updateDesignation(ctxA, x.id, { reportsToDesignationId: y.id }))).toMatchObject({ code: "DESIGNATION_CYCLE" });
      expect(await rejection(updateDesignation(ctxA, x.id, { reportsToDesignationId: x.id }))).toMatchObject({ code: "DESIGNATION_CYCLE" });
    });

    it("two concurrent updates that would together form a designation cycle leave it acyclic", async () => {
      for (let round = 0; round < 5; round++) {
        const X = await createDesignation(ctxA, { title: `Race DX${round}` });
        const Y = await createDesignation(ctxA, { title: `Race DY${round}` });
        const res = await Promise.allSettled([
          updateDesignation(ctxA, X.id, { reportsToDesignationId: Y.id }),
          updateDesignation(ctxA, Y.id, { reportsToDesignationId: X.id }),
        ]);
        expect(res.filter((r) => r.status === "fulfilled").length).toBe(1);
        const rejected = res.find((r) => r.status === "rejected") as PromiseRejectedResult;
        expect(rejected.reason).toMatchObject({ code: "DESIGNATION_CYCLE" });
      }
    });

    it("delete is blocked while in use", async () => {
      const boss = await createDesignation(ctxA, { title: "Del boss" });
      const sub = await createDesignation(ctxA, { title: "Del sub", reportsToDesignationId: boss.id });
      expect(await rejection(deleteDesignation(ctxA, boss.id))).toMatchObject({ code: "DESIGNATION_IN_USE" });
      const eid = await addEmployee(a.tenantId, { designationId: sub.id });
      expect(await rejection(deleteDesignation(ctxA, sub.id))).toMatchObject({ code: "DESIGNATION_IN_USE" });
      await asTenant(t.migratorDb, a.tenantId, (tx) => tx.update(employees).set({ designationId: null }).where(eq(employees.id, eid)));
      await deleteDesignation(ctxA, sub.id);
      await deleteDesignation(ctxA, boss.id);
      expect((await audits(a.tenantId, "designation.deleted", sub.id)).length).toBe(1);
      expect((await audits(a.tenantId, "designation.deleted", boss.id)).length).toBe(1);
    });
  });
});
