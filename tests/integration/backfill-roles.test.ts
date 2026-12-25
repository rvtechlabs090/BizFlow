import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, like } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { roleTemplates, seedCatalogs } from "@/modules/core";
import { backfillRolePermissions } from "@/modules/core/authz/backfill";
import { rolePermissions, roles } from "@/modules/core/db/schema";
import { asTenant, createTestDatabase, type TestDatabase } from "./helpers/db";
import { provisionWithOwner } from "./helpers/ctx";

describe("backfill-role-permissions", () => {
  let t: TestDatabase;
  let tenantId: string;
  let otherTenantId: string;
  let customRoleId: string;

  const grants = (roleKey: string, forTenant: string = tenantId) =>
    asTenant(t.migratorDb, forTenant, async (tx) => {
      const rows = await tx
        .select({ code: rolePermissions.permissionCode, scope: rolePermissions.scope })
        .from(rolePermissions)
        .innerJoin(roles, eq(roles.id, rolePermissions.roleId))
        .where(and(eq(roles.key, roleKey), like(rolePermissions.permissionCode, "hrm.%")));
      return rows.sort((a, b) => a.code.localeCompare(b.code));
    });

  beforeAll(async () => {
    t = await createTestDatabase();
    await seedCatalogs(t.migratorDb);
    ({ tenantId } = await provisionWithOwner(t, "Backfill Co"));
    ({ tenantId: otherTenantId } = await provisionWithOwner(t, "Backfill Other Co"));
    customRoleId = newId();
    // Simulate a tenant created before Phase 2A: strip every hrm grant from every role, add a custom role.
    await asTenant(t.migratorDb, otherTenantId, (tx) =>
      tx.delete(rolePermissions).where(like(rolePermissions.permissionCode, "hrm.%")),
    );
    await asTenant(t.migratorDb, tenantId, async (tx) => {
      await tx.delete(rolePermissions).where(like(rolePermissions.permissionCode, "hrm.%"));
      await tx.insert(roles).values({ id: customRoleId, tenantId, key: "custom_x_abc123", name: "Custom X" });
      await tx.insert(rolePermissions).values({
        tenantId,
        roleId: customRoleId,
        permissionCode: "core.dashboard.read",
        scope: "all",
      });
    });
  });
  afterAll(async () => {
    await t?.drop();
  });

  const TEMPLATE_KEYS = [
    "owner",
    "business_admin",
    "hr_manager",
    "hr_officer",
    "department_manager",
    "employee",
    "payroll_manager",
    "payroll_officer",
  ];
  const wanted = (key: string) =>
    roleTemplates
      .find((x) => x.key === key)!
      .permissions.filter((p) => p.code.startsWith("hrm."))
      .map((p) => ({ code: p.code, scope: p.scope }))
      .sort((a, b) => a.code.localeCompare(b.code));

  it("dry run reports but changes nothing", async () => {
    const r = await backfillRolePermissions(t.migratorDb, { dryRun: true });
    expect(r.grants).toBeGreaterThan(0);
    expect(await grants("owner")).toEqual([]);
  });

  it("a run limited to one tenant leaves the other untouched (dry run on one, real on the other)", async () => {
    const dry = await backfillRolePermissions(t.migratorDb, { dryRun: true, tenantIds: [tenantId] });
    expect(dry.tenants).toBe(1);
    expect(dry.grants).toBeGreaterThan(0);
    for (const key of TEMPLATE_KEYS) {
      expect(await grants(key, tenantId), key).toEqual([]);
      expect(await grants(key, otherTenantId), key).toEqual([]);
    }
    const real = await backfillRolePermissions(t.migratorDb, { tenantIds: [otherTenantId] });
    expect(real.tenants).toBe(1);
    for (const key of TEMPLATE_KEYS) {
      expect(await grants(key, otherTenantId), key).toEqual(wanted(key));
      expect(await grants(key, tenantId), key).toEqual([]);
    }
  });

  it("restores the template mapping on system roles, with the template scopes", async () => {
    const all = await backfillRolePermissions(t.migratorDb);
    // the other tenant was already restored: only the first tenant's grants are added now
    expect(all.tenants).toBe(2);
    for (const key of TEMPLATE_KEYS) {
      expect(await grants(key), key).toEqual(wanted(key));
      expect(await grants(key, otherTenantId), key).toEqual(wanted(key));
    }
    const dm = await grants("department_manager");
    expect(dm.find((g) => g.code === "hrm.employee.read")?.scope).toBe("department");
  });

  it("is idempotent: a second run adds nothing", async () => {
    const r = await backfillRolePermissions(t.migratorDb);
    expect(r.grants).toBe(0);
    expect(r.rolesTouched).toBe(0);
  });

  it("never touches custom roles and does not overwrite a tenant's own scope choice", async () => {
    const custom = await asTenant(t.migratorDb, tenantId, (tx) =>
      tx.select().from(rolePermissions).where(eq(rolePermissions.roleId, customRoleId)),
    );
    expect(custom.map((c) => c.permissionCode)).toEqual(["core.dashboard.read"]);

    // Tenant narrowed one grant on hr_officer and removed another; only the removed one comes back.
    await asTenant(t.migratorDb, tenantId, async (tx) => {
      const [hr] = await tx.select({ id: roles.id }).from(roles).where(eq(roles.key, "hr_officer"));
      await tx
        .update(rolePermissions)
        .set({ scope: "own" })
        .where(and(eq(rolePermissions.roleId, hr!.id), eq(rolePermissions.permissionCode, "hrm.employee.read")));
      await tx
        .delete(rolePermissions)
        .where(and(eq(rolePermissions.roleId, hr!.id), eq(rolePermissions.permissionCode, "hrm.document.read")));
    });
    const r = await backfillRolePermissions(t.migratorDb);
    expect(r.byRole).toEqual({ hr_officer: 1 });
    const hr = await grants("hr_officer");
    expect(hr.find((g) => g.code === "hrm.employee.read")?.scope).toBe("own");
    expect(hr.find((g) => g.code === "hrm.document.read")?.scope).toBe("all");
  });
});
