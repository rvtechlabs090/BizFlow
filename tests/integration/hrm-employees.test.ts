import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { decryptField } from "@/lib/crypto";
import { auditLogs, branches, outboxEvents } from "@/modules/core/db/schema";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import { employees } from "@/modules/hrm/db/schema";
import {
  addEmergencyContact,
  createEmployee,
  getEmployee,
  listEmployees,
  listEmploymentHistory,
  removeEmergencyContact,
  updateEmployee,
} from "@/modules/hrm/service/employees";
import { provision } from "./helpers/membersFixture";
import { ctxWithHrm, mkDepartment, mkDesignation, mkEmployee } from "./helpers/hrmFixtures";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";

const R = "hrm.employee.read";
const C = "hrm.employee.create";
const U = "hrm.employee.update";
const S = "hrm.employee.sensitive.read";
const ALL = [R, C, U, S];
const today = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Colombo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

describe("hrm employees service", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 8 });
    await seedCatalogs(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  const newTenant = async () => (await provision(t, `Biz ${newId()}`)).tenantId;
  const person = (over: Record<string, unknown> = {}) => ({
    firstName: "Ann",
    lastName: "Lee",
    employmentType: "permanent",
    joinedOn: "2026-01-05",
    ...over,
  });
  const rawRow = (tenantId: string, id: string) =>
    asTenant(t.migratorDb, tenantId, async (tx) => (await tx.select().from(employees).where(eq(employees.id, id)))[0]!);

  it("enforces case-insensitive email uniqueness on create and update", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const a = await createEmployee(ctx, person({ email: "dup@x.test" }), t.appDb);
    const err = await rejection(createEmployee(ctx, person({ firstName: "Bob", email: "DUP@x.test" }), t.appDb));
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).code).toBe("EMPLOYEE_EMAIL_TAKEN");
    const b = await createEmployee(ctx, person({ firstName: "Bob", email: "bob@x.test" }), t.appDb);
    const err2 = await rejection(updateEmployee(ctx, b.id, { email: "Dup@X.test" }, {}, t.appDb));
    expect((err2 as ConflictError).code).toBe("EMPLOYEE_EMAIL_TAKEN");
    // own email (any case) and clearing it are fine; an unrelated edit never re-checks
    await updateEmployee(ctx, a.id, { email: "DUP@x.test" }, {}, t.appDb);
    await updateEmployee(ctx, b.id, { email: null }, {}, t.appDb);
    // concurrent creates with the same email: exactly one wins
    const res = await Promise.allSettled([
      createEmployee(ctx, person({ firstName: "C1", email: "race@x.test" }), t.appDb),
      createEmployee(ctx, person({ firstName: "C2", email: "race@x.test" }), t.appDb),
    ]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("detail carries the branch name", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const branchId = newId();
    await asTenant(t.migratorDb, tenantId, (tx) => tx.insert(branches).values({ id: branchId, tenantId, name: "Kandy Branch" }));
    const e = await createEmployee(ctx, person({ branchId }), t.appDb);
    expect(e.branchName).toBe("Kandy Branch");
    expect((await createEmployee(ctx, person({ firstName: "Nob" }), t.appDb)).branchName).toBeNull();
  });

  it("requires module + permission", async () => {
    const tenantId = await newTenant();
    const noPerm = await ctxWithHrm(t, tenantId, [R]);
    expect(await rejection(createEmployee(noPerm, person(), t.appDb))).toBeInstanceOf(ForbiddenError);
    const noModule = { ...(await ctxWithHrm(t, tenantId, ALL)), enabledModules: new Set(["core"]) };
    expect(await rejection(listEmployees(noModule, {}, t.appDb))).toBeInstanceOf(ForbiddenError);
  });

  it("creates with a generated number, join history, outbox event and audit", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const dept = await mkDepartment(t, tenantId);
    const a = await createEmployee(ctx, person({ email: " Ann@X.TEST ", departmentId: dept, nic: "123456789v" }), t.appDb);
    const b = await createEmployee(ctx, person({ firstName: "Bob" }), t.appDb);
    expect(a.employeeNo).toBe("EMP-0001");
    expect(b.employeeNo).toBe("EMP-0002");
    expect(a.fullName).toBe("Ann Lee");
    expect(a.email).toBe("ann@x.test");
    expect(a.nic).toBe("123456789V");
    expect(a.status).toBe("active");
    expect(a.departmentName).toBeTruthy();

    const hist = await listEmploymentHistory(ctx, a.id, t.appDb);
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({ changeType: "join", effectiveOn: "2026-01-05" });
    expect(hist[0]!.to).toMatchObject({ departmentId: dept, employmentType: "permanent" });

    const ev = await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(outboxEvents).where(eq(outboxEvents.type, "EmployeeJoined")));
    expect(ev.map((e) => (e.payload as { employeeId: string }).employeeId).sort()).toEqual([a.id, b.id].sort());
    const aud = await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(auditLogs).where(eq(auditLogs.action, "employee.created")));
    expect(aud).toHaveLength(2);
  });

  it("accepts a custom number and rejects a duplicate", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const a = await createEmployee(ctx, person({ employeeNo: "HR/001" }), t.appDb);
    expect(a.employeeNo).toBe("HR/001");
    const err = await rejection(createEmployee(ctx, person({ employeeNo: "HR/001" }), t.appDb));
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).code).toBe("EMPLOYEE_NO_TAKEN");
  });

  it("generated numbers skip numbers already taken by a custom one", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    await createEmployee(ctx, person({ employeeNo: "EMP-0001" }), t.appDb);
    const b = await createEmployee(ctx, person(), t.appDb);
    expect(b.employeeNo).toBe("EMP-0002");
  });

  it("20 concurrent creates give 20 distinct numbers", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const made = await Promise.all(
      Array.from({ length: 20 }, (_, i) => createEmployee(ctx, person({ firstName: `P${i}` }), t.appDb)),
    );
    expect(new Set(made.map((m) => m.employeeNo)).size).toBe(20);
  });

  it("enforces the plan limit on active|on_notice only", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const ids: string[] = [];
    for (let i = 0; i < 25; i++) ids.push(await mkEmployee(t, tenantId, { employeeNo: `X${i}` }));
    const err = await rejection(createEmployee(ctx, person(), t.appDb));
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).code).toBe("PLAN_LIMIT");
    await asTenant(t.migratorDb, tenantId, (tx) =>
      tx.update(employees).set({ status: "resigned", leftOn: "2026-02-01" }).where(eq(employees.id, ids[0]!)),
    );
    await expect(createEmployee(ctx, person(), t.appDb)).resolves.toBeTruthy();
  });

  it("parallel creates at the plan limit: exactly the allowed number succeed", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    for (let i = 0; i < 23; i++) await mkEmployee(t, tenantId, { employeeNo: `Y${i}` });
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) => createEmployee(ctx, person({ firstName: `Q${i}` }), t.appDb)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    for (const r of results) {
      if (r.status === "rejected") expect((r.reason as ConflictError).code).toBe("PLAN_LIMIT");
    }
  });

  describe("scope", () => {
    it("all / department / own / unlinked", async () => {
      const tenantId = await newTenant();
      const root = await mkDepartment(t, tenantId, { name: "Root" });
      const child = await mkDepartment(t, tenantId, { name: "Child", parentId: root });
      const other = await mkDepartment(t, tenantId, { name: "Other" });
      const eRoot = await mkEmployee(t, tenantId, { employeeNo: "S1", fullName: "In Root", departmentId: root });
      const eChild = await mkEmployee(t, tenantId, { employeeNo: "S2", fullName: "In Child", departmentId: child });
      const eOther = await mkEmployee(t, tenantId, { employeeNo: "S3", fullName: "In Other", departmentId: other });
      const eNone = await mkEmployee(t, tenantId, { employeeNo: "S4", fullName: "No Dept" });

      const all = await ctxWithHrm(t, tenantId, { [R]: "all" });
      expect((await listEmployees(all, {}, t.appDb)).total).toBe(4);

      // department scope: the enricher (Task 6) supplies headed + descendants + own; set directly here.
      const mgr = await ctxWithHrm(t, tenantId, { [R]: "department", [U]: "department" }, { departmentIds: [root, child] });
      const l = await listEmployees(mgr, {}, t.appDb);
      expect(l.rows.map((r) => r.id).sort()).toEqual([eRoot, eChild].sort());
      expect(l.total).toBe(2);
      expect(await rejection(getEmployee(mgr, eOther, t.appDb))).toBeInstanceOf(NotFoundError);
      expect(await rejection(getEmployee(mgr, eNone, t.appDb))).toBeInstanceOf(NotFoundError);
      expect(await rejection(updateEmployee(mgr, eOther, { phone: "0771234567" }, {}, t.appDb))).toBeInstanceOf(NotFoundError);
      await expect(updateEmployee(mgr, eChild, { phone: "0771234567" }, {}, t.appDb)).resolves.toBeTruthy();

      const own = await ctxWithHrm(t, tenantId, { [R]: "own" }, { employeeId: eOther });
      expect((await listEmployees(own, {}, t.appDb)).rows.map((r) => r.id)).toEqual([eOther]);
      expect(await rejection(getEmployee(own, eRoot, t.appDb))).toBeInstanceOf(NotFoundError);

      const unlinked = await ctxWithHrm(t, tenantId, { [R]: "own" });
      expect(await listEmployees(unlinked, {}, t.appDb)).toEqual({ rows: [], total: 0 });
      const deptNoIds = await ctxWithHrm(t, tenantId, { [R]: "department" });
      expect((await listEmployees(deptNoIds, {}, t.appDb)).total).toBe(0);
    });

    it("an own-scope caller cannot update, read history of or edit contacts of someone else", async () => {
      const tenantId = await newTenant();
      const me = await mkEmployee(t, tenantId);
      const other = await mkEmployee(t, tenantId);
      const own = await ctxWithHrm(t, tenantId, { [R]: "own", [U]: "own" }, { employeeId: me });
      expect(await rejection(updateEmployee(own, other, { phone: "0771234567" }, {}, t.appDb))).toBeInstanceOf(NotFoundError);
      expect(await rejection(listEmploymentHistory(own, other, t.appDb))).toBeInstanceOf(NotFoundError);
      expect(await rejection(addEmergencyContact(own, other, { name: "A", relationship: "B", phone: "0771234567" }, t.appDb))).toBeInstanceOf(NotFoundError);
      await expect(listEmploymentHistory(own, me, t.appDb)).resolves.toEqual([]);
    });

    it("another tenant's employee is NotFound", async () => {
      const a = await newTenant();
      const b = await newTenant();
      const foreign = await mkEmployee(t, b);
      const ctxA = await ctxWithHrm(t, a, ALL);
      expect(await rejection(getEmployee(ctxA, foreign, t.appDb))).toBeInstanceOf(NotFoundError);
      expect(await rejection(updateEmployee(ctxA, foreign, { phone: "0771234567" }, {}, t.appDb))).toBeInstanceOf(NotFoundError);
      expect(await rejection(listEmploymentHistory(ctxA, foreign, t.appDb))).toBeInstanceOf(NotFoundError);
      expect((await listEmployees(ctxA, {}, t.appDb)).total).toBe(0);
    });
  });

  describe("sensitive fields", () => {
    const sensitive = { nic: "123456789V", dob: "1990-03-04", bankName: "BOC", bankBranch: "Fort", bankAccountNo: "00112233" };

    it("hidden without hrm.employee.sensitive.read, visible with it or on one's own record", async () => {
      const tenantId = await newTenant();
      const full = await ctxWithHrm(t, tenantId, ALL);
      const created = await createEmployee(full, person(sensitive), t.appDb);
      expect(created).toMatchObject({ ...sensitive, sensitiveHidden: false });

      const reader = await ctxWithHrm(t, tenantId, [R]);
      const hidden = await getEmployee(reader, created.id, t.appDb);
      expect(hidden).toMatchObject({ nic: null, dob: null, bankName: null, bankBranch: null, bankAccountNo: null, sensitiveHidden: true });
      expect(JSON.stringify(await listEmployees(reader, {}, t.appDb))).not.toMatch(/123456789V|00112233|1990-03-04/);

      expect((await getEmployee(full, created.id, t.appDb)).bankAccountNo).toBe("00112233");

      const self = await ctxWithHrm(t, tenantId, { [R]: "own" }, { employeeId: created.id });
      expect(await getEmployee(self, created.id, t.appDb)).toMatchObject({ ...sensitive, sensitiveHidden: false });
    });

    it("lists never contain sensitive keys", async () => {
      const tenantId = await newTenant();
      const full = await ctxWithHrm(t, tenantId, ALL);
      await createEmployee(full, person(sensitive), t.appDb);
      const { rows } = await listEmployees(full, {}, t.appDb);
      for (const k of ["nic", "dob", "bankName", "bankBranch", "bankAccountNo"]) expect(rows[0]).not.toHaveProperty(k);
    });

    it("setting sensitive fields without the permission is a ValidationError, not a silent drop", async () => {
      const tenantId = await newTenant();
      const noSens = await ctxWithHrm(t, tenantId, [R, C, U]);
      const err = await rejection(createEmployee(noSens, person({ nic: "123456789V" }), t.appDb));
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).fieldErrors.nic).toBeDefined();
      const ok = await createEmployee(noSens, person(), t.appDb);
      const err2 = await rejection(updateEmployee(noSens, ok.id, { bankAccountNo: "1" }, {}, t.appDb));
      expect(err2).toBeInstanceOf(ValidationError);
    });

    it("bank account is ciphertext at rest and absent from audit rows", async () => {
      const tenantId = await newTenant();
      const full = await ctxWithHrm(t, tenantId, ALL);
      const e = await createEmployee(full, person(sensitive), t.appDb);
      await updateEmployee(full, e.id, { bankAccountNo: "99887766", phone: "0771234567" }, {}, t.appDb);
      const row = await rawRow(tenantId, e.id);
      expect(row.bankAccountNo).not.toBe("99887766");
      expect(row.bankAccountNo).not.toContain("99887766");
      expect(decryptField(row.bankAccountNo!, { aad: `${tenantId}:employee:${e.id}` })).toBe("99887766");
      const aud = await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(auditLogs));
      const dump = JSON.stringify(aud);
      expect(dump).not.toMatch(/00112233|99887766|123456789V|1990-03-04/);
    });
  });

  describe("update and history", () => {
    it("writes promotion / transfer / status history rows", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      const d1 = await mkDepartment(t, tenantId);
      const d2 = await mkDepartment(t, tenantId);
      const g1 = await mkDesignation(t, tenantId);
      const g2 = await mkDesignation(t, tenantId);
      const boss = await mkEmployee(t, tenantId);
      const e = await createEmployee(ctx, person({ departmentId: d1, designationId: g1 }), t.appDb);

      await updateEmployee(ctx, e.id, { designationId: g2 }, { effectiveOn: "2026-02-01" }, t.appDb);
      await updateEmployee(ctx, e.id, { departmentId: d2, managerEmployeeId: boss }, { effectiveOn: "2026-03-01" }, t.appDb);
      const upd = await updateEmployee(ctx, e.id, { employmentType: "contract", phone: "0771234567" }, {}, t.appDb);
      expect(upd.employmentType).toBe("contract");
      expect(upd.phone).toBe("0771234567");

      const h = await listEmploymentHistory(ctx, e.id, t.appDb);
      expect(h.map((x) => x.changeType)).toEqual(["status", "transfer", "promotion", "join"]);
      expect(h[0]).toMatchObject({ effectiveOn: today(), from: { employmentType: "permanent" }, to: { employmentType: "contract" } });
      expect(h[1]).toMatchObject({
        effectiveOn: "2026-03-01",
        from: { departmentId: d1, managerEmployeeId: null },
        to: { departmentId: d2, managerEmployeeId: boss },
      });
      expect(h[2]).toMatchObject({ effectiveOn: "2026-02-01", from: { designationId: g1 }, to: { designationId: g2 } });
    });

    it("no history row when tracked fields are unchanged", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      const e = await createEmployee(ctx, person(), t.appDb);
      await updateEmployee(ctx, e.id, { phone: "0771234567", employmentType: "permanent" }, {}, t.appDb);
      expect(await listEmploymentHistory(ctx, e.id, t.appDb)).toHaveLength(1);
    });

    it("effectiveOn before joined_on or in the future is rejected", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      const g = await mkDesignation(t, tenantId);
      const e = await createEmployee(ctx, person(), t.appDb);
      for (const effectiveOn of ["2025-12-31", "2999-01-01"]) {
        const err = await rejection(updateEmployee(ctx, e.id, { designationId: g }, { effectiveOn }, t.appDb));
        expect(err).toBeInstanceOf(ValidationError);
        expect((err as ValidationError).fieldErrors.effectiveOn).toBeDefined();
      }
    });

    it("status / leftOn / confirmedOn are unknown keys", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      const e = await createEmployee(ctx, person(), t.appDb);
      for (const k of ["status", "leftOn", "confirmedOn"]) {
        const err = await rejection(updateEmployee(ctx, e.id, { [k]: "resigned" }, {}, t.appDb));
        expect(err).toBeInstanceOf(ValidationError);
      }
    });

    it("exited employees reject updates", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      const id = await mkEmployee(t, tenantId, { status: "terminated", leftOn: "2026-02-01" });
      const err = await rejection(updateEmployee(ctx, id, { phone: "0771234567" }, {}, t.appDb));
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as ConflictError).code).toBe("EMPLOYEE_EXITED");
      expect(await rejection(addEmergencyContact(ctx, id, { name: "A", relationship: "B", phone: "0771234567" }, t.appDb))).toBeInstanceOf(ConflictError);
    });

    it("validates department, designation, branch and manager inside the tenant", async () => {
      const a = await newTenant();
      const b = await newTenant();
      const ctx = await ctxWithHrm(t, a, ALL);
      const foreignDept = await mkDepartment(t, b);
      const foreignDesig = await mkDesignation(t, b);
      const foreignEmp = await mkEmployee(t, b);
      for (const [k, v] of [
        ["departmentId", foreignDept],
        ["designationId", foreignDesig],
        ["branchId", newId()],
        ["managerEmployeeId", foreignEmp],
      ] as const) {
        const err = await rejection(createEmployee(ctx, person({ [k]: v }), t.appDb));
        expect(err).toBeInstanceOf(ValidationError);
        expect((err as ValidationError).fieldErrors[k]).toBeDefined();
      }
    });

    it("manager must be active or on notice", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      const gone = await mkEmployee(t, tenantId, { status: "resigned", leftOn: "2026-02-01" });
      const err = await rejection(createEmployee(ctx, person({ managerEmployeeId: gone }), t.appDb));
      expect(err).toBeInstanceOf(ValidationError);
      const onNotice = await mkEmployee(t, tenantId, { status: "on_notice" });
      await expect(createEmployee(ctx, person({ managerEmployeeId: onNotice }), t.appDb)).resolves.toBeTruthy();
    });

    it("rejects manager cycles, self-manager and chains deeper than 20", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      const a = await mkEmployee(t, tenantId);
      const b = await mkEmployee(t, tenantId, { managerEmployeeId: a });
      const c = await mkEmployee(t, tenantId, { managerEmployeeId: b });

      const self = await rejection(updateEmployee(ctx, a, { managerEmployeeId: a }, {}, t.appDb));
      expect((self as ConflictError).code).toBe("MANAGER_CYCLE");
      const two = await rejection(updateEmployee(ctx, a, { managerEmployeeId: b }, {}, t.appDb));
      expect((two as ConflictError).code).toBe("MANAGER_CYCLE");
      const three = await rejection(updateEmployee(ctx, a, { managerEmployeeId: c }, {}, t.appDb));
      expect((three as ConflictError).code).toBe("MANAGER_CYCLE");

      // chain: top <- m1 <- ... <- m20 (m20 has 20 managers); a new report of m20 would have 21.
      let prev = await mkEmployee(t, tenantId);
      for (let i = 0; i < 20; i++) prev = await mkEmployee(t, tenantId, { managerEmployeeId: prev });
      const deep = await rejection(createEmployee(ctx, person({ managerEmployeeId: prev }), t.appDb));
      expect((deep as ConflictError).code).toBe("MANAGER_DEPTH");
      const parent = await mkEmployee(t, tenantId);
      await expect(updateEmployee(ctx, c, { managerEmployeeId: parent }, {}, t.appDb)).resolves.toBeTruthy();
    });

    it("duplicate NIC is a conflict", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      await createEmployee(ctx, person({ nic: "123456789V" }), t.appDb);
      const err = await rejection(createEmployee(ctx, person({ nic: "123456789v" }), t.appDb));
      expect((err as ConflictError).code).toBe("NIC_TAKEN");
    });

    it("emergency contacts add and remove, scoped and audited", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      const e = await createEmployee(ctx, person(), t.appDb);
      await addEmergencyContact(ctx, e.id, { name: "Bea", relationship: "Spouse", phone: "0771234567" }, t.appDb);
      const d = await getEmployee(ctx, e.id, t.appDb);
      expect(d.emergencyContacts).toHaveLength(1);
      await removeEmergencyContact(ctx, e.id, d.emergencyContacts[0]!.id, t.appDb);
      expect((await getEmployee(ctx, e.id, t.appDb)).emergencyContacts).toHaveLength(0);
      expect(await rejection(removeEmergencyContact(ctx, e.id, newId(), t.appDb))).toBeInstanceOf(NotFoundError);
    });
  });

  describe("hardening", () => {
    it("moving an employee under a manager is bounded by the depth of their own reports", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      let a = await mkEmployee(t, tenantId);
      for (let i = 1; i < 20; i++) a = await mkEmployee(t, tenantId, { managerEmployeeId: a }); // A1..A20
      const b1 = await mkEmployee(t, tenantId);
      let b = b1;
      for (let i = 1; i < 10; i++) b = await mkEmployee(t, tenantId, { managerEmployeeId: b }); // B1..B10
      const err = await rejection(updateEmployee(ctx, b1, { managerEmployeeId: a }, {}, t.appDb));
      expect((err as ConflictError).code).toBe("MANAGER_DEPTH");
      // a shallow case passes
      const shallow = await mkEmployee(t, tenantId);
      await expect(updateEmployee(ctx, b1, { managerEmployeeId: shallow }, {}, t.appDb)).resolves.toBeTruthy();
    });

    it("audit names the sensitive fields that changed, never values or ciphertext", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      const e = await createEmployee(ctx, person({ bankAccountNo: "11112222" }), t.appDb);
      await updateEmployee(ctx, e.id, { bankAccountNo: "33334444" }, {}, t.appDb);
      await updateEmployee(ctx, e.id, { bankAccountNo: "33334444" }, {}, t.appDb); // unchanged
      const rows = await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(auditLogs).where(eq(auditLogs.action, "employee.updated")));
      expect(rows).toHaveLength(2);
      const changed = rows.map((r) => (r.after as { sensitiveChanged: string[] }).sensitiveChanged);
      expect(changed.filter((c) => c.length)).toEqual([["bankAccountNo"]]);
      expect(changed.filter((c) => !c.length)).toHaveLength(1);
      const cipher = (await rawRow(tenantId, e.id)).bankAccountNo!;
      const dump = JSON.stringify(rows);
      expect(dump).not.toContain("33334444");
      expect(dump).not.toContain("11112222");
      expect(dump).not.toContain(cipher);
    });

    it("joinedOn is immutable; probation not before joining; dob in the past", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      expect(await rejection(createEmployee(ctx, person({ probationEndsOn: "2026-01-04" }), t.appDb))).toBeInstanceOf(ValidationError);
      expect(await rejection(createEmployee(ctx, person({ dob: today() }), t.appDb))).toBeInstanceOf(ValidationError);
      const e = await createEmployee(ctx, person({ probationEndsOn: "2026-04-05", dob: "1990-01-01" }), t.appDb);
      expect(await rejection(updateEmployee(ctx, e.id, { joinedOn: "2026-01-06" }, {}, t.appDb))).toBeInstanceOf(ValidationError);
      expect(await rejection(updateEmployee(ctx, e.id, { probationEndsOn: "2025-12-01" }, {}, t.appDb))).toBeInstanceOf(ValidationError);
      expect(await rejection(updateEmployee(ctx, e.id, { dob: "2999-01-01" }, {}, t.appDb))).toBeInstanceOf(ValidationError);
    });

    it("malformed ids are NotFound, not a database error", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      const e = await createEmployee(ctx, person(), t.appDb);
      expect(await rejection(getEmployee(ctx, "nope", t.appDb))).toBeInstanceOf(NotFoundError);
      expect(await rejection(updateEmployee(ctx, "nope", { phone: "0771234567" }, {}, t.appDb))).toBeInstanceOf(NotFoundError);
      expect(await rejection(listEmploymentHistory(ctx, "nope", t.appDb))).toBeInstanceOf(NotFoundError);
      expect(await rejection(addEmergencyContact(ctx, "nope", { name: "A", relationship: "B", phone: "0771234567" }, t.appDb))).toBeInstanceOf(NotFoundError);
      expect(await rejection(removeEmergencyContact(ctx, e.id, "nope", t.appDb))).toBeInstanceOf(NotFoundError);
    });

    it("a contact cannot be removed through another employee's id", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      const e1 = await createEmployee(ctx, person(), t.appDb);
      const e2 = await createEmployee(ctx, person({ firstName: "Bob" }), t.appDb);
      const c = await addEmergencyContact(ctx, e1.id, { name: "A", relationship: "B", phone: "0771234567" }, t.appDb);
      expect(await rejection(removeEmergencyContact(ctx, e2.id, c.id, t.appDb))).toBeInstanceOf(NotFoundError);
      expect((await getEmployee(ctx, e1.id, t.appDb)).emergencyContacts).toHaveLength(1);
    });

    it("blank strings from forms clear optional fields", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      const e = await createEmployee(ctx, person({ email: "", phone: "0771234567", departmentId: "" }), t.appDb);
      expect(e.email).toBeNull();
      expect((await updateEmployee(ctx, e.id, { phone: "" }, {}, t.appDb)).phone).toBeNull();
    });
  });

  describe("list", () => {
    it("search escapes % and _, matches number/name/email/phone; page size capped", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      await mkEmployee(t, tenantId, { employeeNo: "A1", fullName: "100% Real", email: "pct@x.test", phone: "0771110000" });
      await mkEmployee(t, tenantId, { employeeNo: "A2", fullName: "Under_score", email: "us@x.test" });
      await mkEmployee(t, tenantId, { employeeNo: "A3", fullName: "Plain Name", email: "plain@x.test" });
      expect((await listEmployees(ctx, { search: "%" }, t.appDb)).rows.map((r) => r.employeeNo)).toEqual(["A1"]);
      expect((await listEmployees(ctx, { search: "_" }, t.appDb)).rows.map((r) => r.employeeNo)).toEqual(["A2"]);
      expect((await listEmployees(ctx, { search: "a3" }, t.appDb)).total).toBe(1);
      expect((await listEmployees(ctx, { search: "plain@" }, t.appDb)).total).toBe(1);
      expect((await listEmployees(ctx, { search: "0771110" }, t.appDb)).total).toBe(1);
      expect((await listEmployees(ctx, { search: "real" }, t.appDb)).total).toBe(1);
    });

    it("paginates in employee_no order; page size default 25, capped at 100", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      for (let i = 0; i < 7; i++) await mkEmployee(t, tenantId, { employeeNo: `P${i}` });
      const p1 = await listEmployees(ctx, { pageSize: 3 }, t.appDb);
      const p3 = await listEmployees(ctx, { pageSize: 3, page: 3 }, t.appDb);
      expect(p1.rows.map((r) => r.employeeNo)).toEqual(["P0", "P1", "P2"]);
      expect(p3.rows.map((r) => r.employeeNo)).toEqual(["P6"]);
      expect(p1.total).toBe(7);
      expect((await listEmployees(ctx, { pageSize: 100000 }, t.appDb)).rows).toHaveLength(7);
      for (let i = 7; i < 105; i++) await mkEmployee(t, tenantId, { employeeNo: `P${String(i).padStart(3, "0")}` });
      expect((await listEmployees(ctx, {}, t.appDb)).rows).toHaveLength(25);
      const capped = await listEmployees(ctx, { pageSize: 100000 }, t.appDb);
      expect(capped.rows).toHaveLength(100);
      expect(capped.total).toBe(105);
      expect((await listEmployees(ctx, { page: "2", pageSize: "50" }, t.appDb)).rows).toHaveLength(50);
    });

    it("filters by department, designation, branch and status", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      const d = await mkDepartment(t, tenantId);
      const g = await mkDesignation(t, tenantId);
      const e1 = await mkEmployee(t, tenantId, { departmentId: d, designationId: g });
      await mkEmployee(t, tenantId, { status: "resigned", leftOn: "2026-02-01" });
      expect((await listEmployees(ctx, { departmentId: d }, t.appDb)).rows.map((r) => r.id)).toEqual([e1]);
      expect((await listEmployees(ctx, { designationId: g }, t.appDb)).total).toBe(1);
      expect((await listEmployees(ctx, { status: "resigned" }, t.appDb)).total).toBe(1);
      expect((await listEmployees(ctx, { status: "active" }, t.appDb)).total).toBe(1);
    });
  });
});
