// HRM schema guarantees (Phase 2A Task 3). Probes use the migrator handle inside a tenant context
// (FORCE RLS binds the owner too), like schema-constraints.test.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { branches, files, invitations, memberships, tenants, users } from "@/modules/core/db/schema";
import { findRlsProblems, rlsTables } from "@/modules/core/db/rls";
import {
  departments,
  designations,
  employeeDocuments,
  employeeEmergencyContacts,
  employees,
  employmentHistory,
  lifecycleCases,
} from "@/modules/hrm/db/schema";
import { asTenant, createTestDatabase, pgCode, pgConstraint, rejection, type TestDatabase } from "./helpers/db";

const FK_VIOLATION = "23503";
const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";

/** Asserts an FK violation of the named constraint. */
async function expectFk(p: Promise<unknown>, constraint: string) {
  const err = await rejection(p);
  expect(pgCode(err)).toBe(FK_VIOLATION);
  expect(pgConstraint(err)).toBe(constraint);
}

describe("hrm schema", () => {
  let t: TestDatabase;
  const A = newId();
  const B = newId();
  const userA = newId();
  let n = 0;

  const emp = (tenantId: string, over: Record<string, unknown> = {}) => ({
    id: newId(),
    tenantId,
    employeeNo: `EMP-${++n}`,
    firstName: "Ann",
    lastName: "Lee",
    fullName: "Ann Lee",
    employmentType: "permanent" as const,
    joinedOn: "2026-01-01",
    ...over,
  });
  const insertEmp = (tenantId: string, over: Record<string, unknown> = {}) =>
    asTenant(t.migratorDb, tenantId, (tx) => tx.insert(employees).values(emp(tenantId, over) as typeof employees.$inferInsert));

  beforeAll(async () => {
    t = await createTestDatabase();
    await t.migratorDb.insert(tenants).values([
      { id: A, name: "A", status: "active" },
      { id: B, name: "B", status: "active" },
    ]);
    await t.migratorDb.insert(users).values({ id: userA, email: "u@a.test", name: "U" });
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("every new table is in rlsTables and findRlsProblems is clean", async () => {
    for (const table of [
      "departments",
      "designations",
      "employees",
      "employee_emergency_contacts",
      "employment_history",
      "employee_documents",
      "lifecycle_cases",
      "hrm_counters",
    ]) {
      expect(rlsTables as readonly string[], table).toContain(table);
    }
    expect(await findRlsProblems(t.migratorDb)).toEqual([]);
  });

  it("employee_no is unique per tenant but reusable across tenants", async () => {
    await insertEmp(A, { employeeNo: "EMP-X" });
    expect(pgCode(await rejection(insertEmp(A, { employeeNo: "EMP-X" })))).toBe(UNIQUE_VIOLATION);
    await insertEmp(B, { employeeNo: "EMP-X" });
  });

  it("NIC is unique per tenant, case-insensitively, and may be null repeatedly", async () => {
    await insertEmp(A, { nic: "123456789v" });
    expect(pgCode(await rejection(insertEmp(A, { nic: "123456789V" })))).toBe(UNIQUE_VIOLATION);
    await insertEmp(B, { nic: "123456789V" });
    await insertEmp(A, { nic: null });
    await insertEmp(A, { nic: null });
  });

  it("an employee cannot be their own manager", async () => {
    const id = newId();
    expect(pgCode(await rejection(insertEmp(A, { id, managerEmployeeId: id })))).toBe(CHECK_VIOLATION);
  });

  it("left_on may not precede joined_on", async () => {
    expect(pgCode(await rejection(insertEmp(A, { joinedOn: "2026-05-01", leftOn: "2026-04-30" })))).toBe(CHECK_VIOLATION);
    await insertEmp(A, { joinedOn: "2026-05-01", leftOn: "2026-05-01" });
  });

  it("enum columns reject invalid values", async () => {
    for (const over of [
      { status: "gone" },
      { employmentType: "volunteer" },
      { gender: "x" },
      { maritalStatus: "complicated" },
    ]) {
      expect(pgCode(await rejection(insertEmp(A, over))), JSON.stringify(over)).toBe(CHECK_VIOLATION);
    }
  });

  it("department names are unique per tenant, case-insensitively", async () => {
    const mk = (tenantId: string, name: string) =>
      asTenant(t.migratorDb, tenantId, (tx) => tx.insert(departments).values({ tenantId, name }));
    await mk(A, "Finance");
    expect(pgCode(await rejection(mk(A, "FINANCE")))).toBe(UNIQUE_VIOLATION);
    await mk(B, "Finance");
  });

  it("composite FKs reject a department, manager, branch or file of another tenant", async () => {
    const deptB = newId();
    await asTenant(t.migratorDb, B, (tx) => tx.insert(departments).values({ id: deptB, tenantId: B, name: "Ops" }));
    await expectFk(insertEmp(A, { departmentId: deptB }), "employees_department_fk");

    const empB = emp(B);
    await asTenant(t.migratorDb, B, (tx) => tx.insert(employees).values(empB));
    await expectFk(insertEmp(A, { managerEmployeeId: empB.id }), "employees_manager_fk");

    const branchB = newId();
    await asTenant(t.migratorDb, B, (tx) => tx.insert(branches).values({ id: branchB, tenantId: B, name: "HQ" }));
    await expectFk(insertEmp(A, { branchId: branchB }), "employees_branch_fk");
    await expectFk(
      asTenant(t.migratorDb, A, (tx) => tx.insert(departments).values({ tenantId: A, name: "Branchy", branchId: branchB })),
      "departments_branch_fk",
    );

    const fileB = newId();
    await asTenant(t.migratorDb, B, (tx) =>
      tx.insert(files).values({
        id: fileB,
        tenantId: B,
        storageKey: `k-${fileB}`,
        originalName: "p.png",
        mime: "image/png",
        size: 1,
        sha256: "0".repeat(64),
      }),
    );
    await expectFk(insertEmp(A, { photoFileId: fileB }), "employees_photo_file_fk");
  });

  it("parent, head, reports-to and child-table FKs reject rows of another tenant", async () => {
    const deptB = newId();
    const desigB = newId();
    const empB = emp(B);
    await asTenant(t.migratorDb, B, async (tx) => {
      await tx.insert(departments).values({ id: deptB, tenantId: B, name: `PB-${newId()}` });
      await tx.insert(designations).values({ id: desigB, tenantId: B, title: `DB-${newId()}` });
      await tx.insert(employees).values(empB);
    });
    const inA = (fn: Parameters<typeof asTenant>[2]) => asTenant(t.migratorDb, A, fn);
    const fk = expectFk;
    await fk(inA((tx) => tx.insert(departments).values({ tenantId: A, name: `x-${newId()}`, parentId: deptB })), "departments_parent_fk");
    await fk(inA((tx) => tx.insert(departments).values({ tenantId: A, name: `y-${newId()}`, headEmployeeId: empB.id })), "departments_head_fk");
    await fk(inA((tx) => tx.insert(designations).values({ tenantId: A, title: `z-${newId()}`, reportsToDesignationId: desigB })), "designations_reports_to_fk");
    await fk(inA((tx) => tx.insert(employees).values(emp(A, { designationId: desigB }) as typeof employees.$inferInsert)), "employees_designation_fk");
    await fk(inA((tx) => tx.insert(employeeEmergencyContacts).values({ tenantId: A, employeeId: empB.id, name: "n", relationship: "r", phone: "1" })), "employee_emergency_contacts_employee_fk");
    await fk(inA((tx) => tx.insert(employmentHistory).values({ tenantId: A, employeeId: empB.id, effectiveOn: "2026-01-01", changeType: "join" })), "employment_history_employee_fk");
    await fk(inA((tx) => tx.insert(lifecycleCases).values({ tenantId: A, employeeId: empB.id, type: "onboarding" })), "lifecycle_cases_employee_fk");
    const fileA = newId();
    await asTenant(t.migratorDb, A, (tx) =>
      tx.insert(files).values({ id: fileA, tenantId: A, storageKey: `k-${fileA}`, originalName: "d.pdf", mime: "application/pdf", size: 1, sha256: "0".repeat(64) }),
    );
    await fk(inA((tx) => tx.insert(employeeDocuments).values({ tenantId: A, employeeId: empB.id, type: "other", fileId: fileA, title: "t" })), "employee_documents_employee_fk");
  });

  it("history change_type, document type and lifecycle type/status CHECKs reject invalid values", async () => {
    const e = emp(A);
    const fileA = newId();
    await asTenant(t.migratorDb, A, async (tx) => {
      await tx.insert(employees).values(e);
      await tx.insert(files).values({ id: fileA, tenantId: A, storageKey: `k-${fileA}`, originalName: "d.pdf", mime: "application/pdf", size: 1, sha256: "0".repeat(64) });
    });
    const inA = (fn: Parameters<typeof asTenant>[2]) => asTenant(t.migratorDb, A, fn);
    const bad = async (p: Promise<unknown>) => expect(pgCode(await rejection(p))).toBe(CHECK_VIOLATION);
    await bad(inA((tx) => tx.insert(employmentHistory).values({ tenantId: A, employeeId: e.id, effectiveOn: "2026-01-01", changeType: "bogus" as never })));
    await bad(inA((tx) => tx.insert(employeeDocuments).values({ tenantId: A, employeeId: e.id, type: "bogus" as never, fileId: fileA, title: "t" })));
    await bad(inA((tx) => tx.insert(lifecycleCases).values({ tenantId: A, employeeId: e.id, type: "bogus" as never })));
    await bad(inA((tx) => tx.insert(lifecycleCases).values({ tenantId: A, employeeId: e.id, type: "onboarding", status: "bogus" as never })));
  });

  it("same-tenant references are accepted", async () => {
    const dept = newId();
    await asTenant(t.migratorDb, A, (tx) => tx.insert(departments).values({ id: dept, tenantId: A, name: "Sales" }));
    const boss = emp(A);
    await asTenant(t.migratorDb, A, (tx) => tx.insert(employees).values(boss));
    await insertEmp(A, { departmentId: dept, managerEmployeeId: boss.id });
  });

  it("memberships.employee_id and invitations.employee_id must reference an employee of the same tenant", async () => {
    const empB = emp(B);
    await asTenant(t.migratorDb, B, (tx) => tx.insert(employees).values(empB));
    const empA = emp(A);
    await asTenant(t.migratorDb, A, (tx) => tx.insert(employees).values(empA));

    const bad = await rejection(
      asTenant(t.migratorDb, A, (tx) =>
        tx.insert(memberships).values({ tenantId: A, userId: userA, status: "active", employeeId: empB.id }),
      ),
    );
    expect(pgCode(bad)).toBe(FK_VIOLATION);
    expect(pgConstraint(bad)).toBe("memberships_employee_fk");
    await asTenant(t.migratorDb, A, (tx) =>
      tx.insert(memberships).values({ tenantId: A, userId: userA, status: "active", employeeId: empA.id }),
    );

    const inv = (employeeId: string) =>
      asTenant(t.migratorDb, A, (tx) =>
        tx.insert(invitations).values({
          tenantId: A,
          email: `i${newId()}@x.test`,
          tokenHash: newId(),
          expiresAt: new Date(Date.now() + 1000 * 60),
          employeeId,
        } as typeof invitations.$inferInsert),
      );
    await expectFk(inv(empB.id), "invitations_employee_fk");
    await inv(empA.id);
  });

  it("hrm_counters is keyed by (tenant, key)", async () => {
    const ins = (tenantId: string) =>
      asTenant(t.migratorDb, tenantId, (tx) =>
        tx.execute(sql`insert into hrm_counters (tenant_id, key, value) values (${tenantId}::uuid, 'employee_no', 1)`),
      );
    await ins(A);
    expect(pgCode(await rejection(ins(A)))).toBe(UNIQUE_VIOLATION);
    await ins(B);
  });
});
