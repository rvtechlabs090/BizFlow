// Cross-tenant isolation through withTenant. The app pool has max 1 connection, so every query
// reuses the same physical connection: any context leaking out of a transaction would show up.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { createDb } from "@/modules/core/db/client";
import {
  auditLogs,
  branches,
  files,
  memberships,
  membershipRoles,
  roles,
  subscriptions,
  tenantModules,
  users,
} from "@/modules/core/db/schema";
import { departments, employeeDocuments, employees, leaveRequests, leaveTypes } from "@/modules/hrm/db/schema";
import { setTenantContext, withTenant } from "@/modules/core/tenancy/withTenant";
import { createTestDatabase, pgCode, rejection, type TestDatabase } from "./helpers/db";
import { describeTenantIsolation } from "./helpers/tenantIsolation";
import { seedTwoTenants, type TwoTenants } from "./helpers/tenants";

const INSUFFICIENT_PRIVILEGE = "42501";

describe("withTenant", () => {
  let t: TestDatabase;
  let fx: TwoTenants;
  const appDb = () => t.appDb;

  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 1 });
    fx = await seedTwoTenants(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("reads only own tenant rows", async () => {
    const rows = await withTenant(fx.a.tenantId, (tx) => tx.select().from(branches), appDb());
    expect(rows.map((r) => r.id)).toEqual([fx.a.branchId]);
  });

  it("writes into another tenant are rejected", async () => {
    const err = await rejection(
      withTenant(
        fx.a.tenantId,
        (tx) => tx.insert(branches).values({ tenantId: fx.b.tenantId, name: "evil" }),
        appDb(),
      ),
    );
    expect(pgCode(err)).toBe(INSUFFICIENT_PRIVILEGE);
  });

  it("no context returns zero rows", async () => {
    expect(await appDb().select().from(branches)).toEqual([]);
  });

  it("context does not leak after the transaction (pooled connection reuse)", async () => {
    await withTenant(fx.a.tenantId, (tx) => tx.select().from(branches), appDb());
    expect(await appDb().select().from(branches)).toEqual([]);
    const r = await appDb().execute(sql`select current_setting('app.tenant_id', true) as v`);
    expect(r.rows[0]?.v ?? "").toBe("");
  });

  it("rejects a non-uuid tenant id before touching the database", async () => {
    let called = false;
    const err = await rejection(
      withTenant("x'; drop table", async () => {
        called = true;
      }, appDb()),
    );
    expect(err).toBeDefined();
    expect(called).toBe(false);
    expect(pgCode(err)).toBeUndefined();
  });

  it("rollback restores state and leaves no context behind when fn throws", async () => {
    const err = await rejection(
      withTenant(
        fx.a.tenantId,
        async (tx) => {
          await tx.insert(branches).values({ tenantId: fx.a.tenantId, name: "ghost" });
          throw new Error("boom");
        },
        appDb(),
      ),
    );
    expect((err as Error).message).toBe("boom");
    const rows = await withTenant(fx.a.tenantId, (tx) => tx.select().from(branches), appDb());
    expect(rows.map((r) => r.name)).not.toContain("ghost");
    // Same single connection, no context: nothing visible.
    expect(await appDb().select().from(branches)).toEqual([]);
    const r = await appDb().execute(sql`select current_setting('app.tenant_id', true) as v`);
    expect(r.rows[0]?.v ?? "").toBe("");
  });

  it("setTenantContext switches context inside one transaction", async () => {
    const seen = await appDb().transaction(async (tx) => {
      await setTenantContext(tx, fx.a.tenantId);
      const first = await tx.select().from(branches);
      await setTenantContext(tx, fx.b.tenantId);
      const second = await tx.select().from(branches);
      return { first, second };
    });
    expect(seen.first.map((r) => r.id)).toEqual([fx.a.branchId]);
    expect(seen.second.map((r) => r.id)).toEqual([fx.b.branchId]);
    expect(await rejection(appDb().transaction((tx) => setTenantContext(tx, "nope")))).toBeDefined();
  });

  it("concurrent withTenant calls for different tenants never see each other's rows", async () => {
    const pool = createDb(t.appUrl, 4);
    try {
      const run = (id: string) =>
        withTenant(
          id,
          async (tx) => {
            await tx.execute(sql`select pg_sleep(0.2)`); // force overlap
            return tx.select().from(branches);
          },
          pool,
        );
      const [ra, rb] = await Promise.all([run(fx.a.tenantId), run(fx.b.tenantId)]);
      expect(ra.map((r) => r.id)).toEqual([fx.a.branchId]);
      expect(rb.map((r) => r.id)).toEqual([fx.b.branchId]);
    } finally {
      await pool.$client.end();
    }
  });

  describe("cross-tenant joins and INSERT ... SELECT", () => {
    it("INSERT ... SELECT copies only own rows and cannot target another tenant", async () => {
      await withTenant(
        fx.a.tenantId,
        (tx) =>
          tx.execute(
            sql`insert into branches (id, tenant_id, name) select gen_random_uuid(), tenant_id, name || ' copy' from branches`,
          ),
        appDb(),
      );
      const a = await withTenant(fx.a.tenantId, (tx) => tx.select().from(branches), appDb());
      const b = await withTenant(fx.b.tenantId, (tx) => tx.select().from(branches), appDb());
      expect(a.map((r) => r.name).sort()).toEqual(["HQ A", "HQ A copy"]);
      expect(b.map((r) => r.name)).toEqual(["HQ B"]);

      const err = await rejection(
        withTenant(
          fx.a.tenantId,
          (tx) =>
            tx.execute(
              sql`insert into branches (id, tenant_id, name) select gen_random_uuid(), ${fx.b.tenantId}::uuid, 'x' from branches`,
            ),
          appDb(),
        ),
      );
      expect(pgCode(err)).toBe(INSUFFICIENT_PRIVILEGE);
    });

    it("UPDATE ... FROM and self-joins cannot see or touch the other tenant", async () => {
      const res = await withTenant(
        fx.a.tenantId,
        async (tx) => {
          const upd = await tx.execute(
            sql`update branches x set name = 'pwned' from branches y where y.tenant_id = ${fx.b.tenantId}::uuid`,
          );
          const joined = await tx.execute(
            sql`select y.id from branches x join branches y on true where y.tenant_id = ${fx.b.tenantId}::uuid`,
          );
          return { upd: upd.rowCount, joined: joined.rows.length };
        },
        appDb(),
      );
      expect(res).toEqual({ upd: 0, joined: 0 });
      const b = await withTenant(fx.b.tenantId, (tx) => tx.select().from(branches), appDb());
      expect(b.map((r) => r.name)).toEqual(["HQ B"]);
    });
  });

  // The reusable suite, exercised on a sample of tables (including composite-FK and insert-only ones).
  const tenantsRef = () => ({ a: fx.a, b: fx.b });
  const base = { db: appDb, tenants: tenantsRef };

  describeTenantIsolation({
    ...base,
    table: "branches",
    insertFor: (tx, w) => tx.insert(branches).values({ tenantId: w.tenantId, name: `b-${newId()}` }),
    selectAll: (q) => q.select().from(branches),
  });

  describeTenantIsolation({
    ...base,
    table: "roles",
    insertFor: (tx, w) =>
      tx.insert(roles).values({ tenantId: w.tenantId, key: newId(), name: "R" }),
    selectAll: (q) => q.select().from(roles),
  });

  describeTenantIsolation({
    ...base,
    table: "memberships",
    insertFor: (tx, w) =>
      tx.insert(memberships).values({ tenantId: w.tenantId, userId: w.userId, status: "active" }),
    selectAll: (q) => q.select().from(memberships),
  });

  describeTenantIsolation({
    ...base,
    table: "membership_roles", // composite FKs to memberships and roles
    insertFor: async (tx, w) => {
      const roleId = newId();
      const membershipId = newId();
      const userId = newId();
      await tx.insert(users).values({ id: userId, email: `${userId}@x.test`, name: "U" });
      await tx.insert(roles).values({ id: roleId, tenantId: w.tenantId, key: newId(), name: "R" });
      await tx.insert(memberships).values({
        id: membershipId,
        tenantId: w.tenantId,
        userId,
        status: "active",
      });
      await tx.insert(membershipRoles).values({ tenantId: w.tenantId, membershipId, roleId });
    },
    selectAll: (q) => q.select().from(membershipRoles),
  });

  describeTenantIsolation({
    ...base,
    table: "tenant_modules",
    insertFor: (tx, w) =>
      tx.insert(tenantModules).values({ tenantId: w.tenantId, moduleCode: fx.moduleCode }),
    selectAll: (q) => q.select().from(tenantModules),
  });

  describeTenantIsolation({
    ...base,
    table: "subscriptions",
    insertFor: (tx, w) =>
      tx.insert(subscriptions).values({ tenantId: w.tenantId, planId: fx.planId, status: "active" }),
    selectAll: (q) => q.select().from(subscriptions),
  });

  describeTenantIsolation({
    ...base,
    table: "audit_logs",
    insertOnly: true,
    insertFor: (tx, w) =>
      tx.insert(auditLogs).values({
        tenantId: w.tenantId,
        actorUserId: w.userId,
        action: "test",
        entityType: "test",
      }),
    selectAll: (q) => q.select().from(auditLogs),
  });

  // HRM tables (Phase 2A).
  const newEmployee = (w: { tenantId: string }) => ({
    id: newId(),
    tenantId: w.tenantId,
    employeeNo: `E-${newId()}`,
    firstName: "A",
    lastName: "B",
    fullName: "A B",
    employmentType: "permanent" as const,
    joinedOn: "2026-01-01",
  });

  describeTenantIsolation({
    ...base,
    table: "departments",
    insertFor: (tx, w) => tx.insert(departments).values({ tenantId: w.tenantId, name: `d-${newId()}` }),
    selectAll: (q) => q.select().from(departments),
  });

  describeTenantIsolation({
    ...base,
    table: "employees",
    insertFor: (tx, w) => tx.insert(employees).values(newEmployee(w)),
    selectAll: (q) => q.select().from(employees),
  });

  describeTenantIsolation({
    ...base,
    table: "employee_documents", // composite FKs to employees and files
    insertFor: async (tx, w) => {
      const emp = newEmployee(w);
      const fileId = newId();
      await tx.insert(employees).values(emp);
      await tx.insert(files).values({
        id: fileId,
        tenantId: w.tenantId,
        storageKey: `k-${fileId}`,
        originalName: "x.pdf",
        mime: "application/pdf",
        size: 10,
        sha256: "0".repeat(64),
      });
      await tx
        .insert(employeeDocuments)
        .values({ tenantId: w.tenantId, employeeId: emp.id, type: "other", fileId, title: "T" });
    },
    selectAll: (q) => q.select().from(employeeDocuments),
  });

  // Leave tables (Phase 2B).
  describeTenantIsolation({
    ...base,
    table: "leave_types",
    insertFor: (tx, w) => tx.insert(leaveTypes).values({ tenantId: w.tenantId, name: "Annual", code: `T${newId().slice(-12).replace(/-/g, "")}` }),
    selectAll: (q) => q.select().from(leaveTypes),
  });

  describeTenantIsolation({
    ...base,
    table: "leave_requests", // composite FKs to employees and leave_types
    insertFor: async (tx, w) => {
      const emp = newEmployee(w);
      const typeId = newId();
      await tx.insert(employees).values(emp);
      await tx.insert(leaveTypes).values({ id: typeId, tenantId: w.tenantId, name: "Annual", code: `T${typeId.slice(-12).replace(/-/g, "")}` });
      await tx.insert(leaveRequests).values({
        tenantId: w.tenantId,
        employeeId: emp.id,
        leaveTypeId: typeId,
        fromDate: "2026-03-02",
        toDate: "2026-03-03",
        days: "2.0",
      });
    },
    selectAll: (q) => q.select().from(leaveRequests),
  });
});
