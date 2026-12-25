import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, count, eq } from "drizzle-orm";
import type { Tx } from "@/modules/core/db/client";
import { newId } from "@/lib/ids";
import { ForbiddenError, NotFoundError, RateLimitedError, ValidationError } from "@/lib/errors";
import {
  auditLogs,
  branches,
  memberships,
  membershipRoles,
  modules,
  permissions,
  planModules,
  plans,
  rolePermissions,
  roles,
  subscriptions,
  tenantModules,
  tenantProfiles,
  tenants,
  users,
} from "@/modules/core/db/schema";
import {
  corePermissions,
  allPermissions,
} from "@/modules/core/authz/catalog";
import { roleTemplates } from "@/modules/core/authz/roleTemplates";
import {
  createBusiness,
  provisionTenant,
} from "@/modules/core/tenancy/provisioning";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import { withTenant } from "@/modules/core/tenancy/withTenant";
import { createTestDatabase, rejection, type TestDatabase } from "./helpers/db";

describe("seed catalogs and tenant provisioning", () => {
  let t: TestDatabase;
  const input = (over: Record<string, unknown> = {}) => ({
    name: "Acme Traders",
    ownerUserId: "",
    planCode: "starter",
    ip: "10.0.0.1",
    ...over,
  });
  const mkUser = async (label: string) => {
    const id = newId();
    await t.migratorDb
      .insert(users)
      .values({ id, email: `${label}-${id}@x.test`, name: label });
    return id;
  };
  const prov = async (over: Record<string, unknown> = {}) => {
    const ownerUserId = await mkUser("owner");
    const r = await provisionTenant(
      t.appDb,
      input({ ownerUserId, ...over }) as Parameters<typeof provisionTenant>[1],
    );
    return { ...r, ownerUserId };
  };
  const rolesOf = (tenantId: string) =>
    withTenant(tenantId, (tx) => tx.select().from(roles), t.appDb);
  const permsOf = (tenantId: string, key: string) =>
    withTenant(
      tenantId,
      async (tx) => {
        const [role] = await tx.select().from(roles).where(eq(roles.key, key));
        return tx
          .select()
          .from(rolePermissions)
          .where(eq(rolePermissions.roleId, role!.id));
      },
      t.appDb,
    );
  const countTenants = async () =>
    (await t.migratorDb.select({ n: count() }).from(tenants))[0]!.n;

  beforeAll(async () => {
    t = await createTestDatabase();
    await seedCatalogs(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  describe("seedCatalogs", () => {
    it("is idempotent: running twice leaves counts unchanged", async () => {
      const snap = async () => ({
        m: (await t.migratorDb.select({ n: count() }).from(modules))[0]!.n,
        p: (await t.migratorDb.select({ n: count() }).from(permissions))[0]!.n,
        pl: (await t.migratorDb.select({ n: count() }).from(plans))[0]!.n,
        pm: (await t.migratorDb.select({ n: count() }).from(planModules))[0]!.n,
      });
      const before = await snap();
      await seedCatalogs(t.migratorDb);
      expect(await snap()).toEqual(before);
      expect(before).toEqual({ m: 7, p: allPermissions.length, pl: 4, pm: 3 + 5 + 7 + 7 });
    });

    it("seeds modules with dependencies and the core permission catalog", async () => {
      const mods = await t.migratorDb.select().from(modules);
      const dep = Object.fromEntries(mods.map((m) => [m.code, m.dependsOn]));
      expect(dep).toEqual({
        core: [],
        hrm: ["core"],
        attendance: ["hrm"],
        payroll: ["hrm"],
        crm: ["core"],
        self_service: ["hrm"],
        reports: ["core"],
      });
      const perms = await t.migratorDb.select().from(permissions);
      expect(perms.map((p) => p.code).sort()).toEqual(
        allPermissions.map((p) => p.code).sort(),
      );
      expect(perms.filter((p) => p.moduleCode === "core").map((p) => p.code).sort()).toEqual(
        corePermissions.map((p) => p.code).sort(),
      );
      expect(perms.filter((p) => p.moduleCode === "hrm")).toHaveLength(21);
      expect(perms.every((p) => p.moduleCode === "core" || p.moduleCode === "hrm")).toBe(true);
    });

    it("seeds plans with the specified active flags and modules", async () => {
      const rows = await t.migratorDb.select().from(plans);
      expect(Object.fromEntries(rows.map((p) => [p.code, p.isActive]))).toEqual({
        starter: true,
        business: true,
        professional: false,
        enterprise: false,
      });
      const pm = await t.migratorDb
        .select({ code: plans.code, mod: planModules.moduleCode })
        .from(planModules)
        .innerJoin(plans, eq(plans.id, planModules.planId));
      const by = (code: string) =>
        pm.filter((r) => r.code === code).map((r) => r.mod).sort();
      expect(by("starter")).toEqual(["attendance", "core", "hrm"]);
      expect(by("business")).toEqual(["attendance", "core", "hrm", "payroll", "reports"]);
      expect(by("professional")).toHaveLength(7);
      expect(by("enterprise")).toHaveLength(7);
      const ent = rows.find((p) => p.code === "enterprise")!;
      expect(ent.maxUsers).toBeNull();
    });
  });

  describe("provisionTenant", () => {
    it("creates the tenant, profile, head office, 11 roles and owner membership", async () => {
      const { tenantId, membershipId, ownerUserId } = await prov();
      const [tenant] = await t.migratorDb.select().from(tenants).where(eq(tenants.id, tenantId));
      expect(tenant).toMatchObject({
        name: "Acme Traders",
        status: "active",
        currency: "LKR",
        timezone: "Asia/Colombo",
        country: "LK",
      });
      expect(tenant!.slug).toMatch(/^acme-traders/);

      const r = await rolesOf(tenantId);
      expect(r).toHaveLength(11);
      expect(r.map((x) => x.key).sort()).toEqual(roleTemplates.map((x) => x.key).sort());
      expect(r.filter((x) => x.isSystem).map((x) => x.key)).toEqual(["owner"]);

      await withTenant(
        tenantId,
        async (tx) => {
          expect(await tx.select().from(tenantProfiles)).toHaveLength(1);
          const bs = await tx.select().from(branches);
          expect(bs).toHaveLength(1);
          expect(bs[0]!.isHeadOffice).toBe(true);
          const [m] = await tx.select().from(memberships);
          expect(m).toMatchObject({ id: membershipId, userId: ownerUserId, status: "active" });
          const mr = await tx.select().from(membershipRoles);
          expect(mr).toHaveLength(1);
          const ownerRole = r.find((x) => x.key === "owner")!;
          expect(mr[0]!.roleId).toBe(ownerRole.id);
          expect(mr[0]!.membershipId).toBe(membershipId);
        },
        t.appDb,
      );
    });

    it("Owner holds every catalog permission at scope all", async () => {
      const { tenantId } = await prov();
      const ps = await permsOf(tenantId, "owner");
      expect(ps.map((p) => p.permissionCode).sort()).toEqual(
        allPermissions.map((p) => p.code).sort(),
      );
      expect(ps.every((p) => p.scope === "all")).toBe(true);
    });

    it("each non-owner template matches the intended mapping", async () => {
      const { tenantId } = await prov();
      for (const tpl of roleTemplates.filter((x) => x.key !== "owner")) {
        const ps = await permsOf(tenantId, tpl.key);
        expect(
          ps.map((p) => `${p.permissionCode}:${p.scope}`).sort(),
          tpl.key,
        ).toEqual(tpl.permissions.map((p) => `${p.code}:${p.scope}`).sort());
      }
      const admin = (await permsOf(tenantId, "business_admin")).map((p) => p.permissionCode);
      expect(admin).not.toContain("core.tenant.manage");
      expect(admin).toContain("core.module.manage");
      expect(admin).toContain("core.role.manage");
      expect((await permsOf(tenantId, "employee")).map((p) => p.permissionCode).sort()).toEqual([
        "core.dashboard.read",
        "hrm.department.read",
        "hrm.designation.read",
        "hrm.document.read",
        "hrm.employee.read",
        "hrm.holiday.read",
        "hrm.leave.apply",
        "hrm.leave.read",
      ]);
      expect(
        (await permsOf(tenantId, "external_accountant")).map((p) => p.permissionCode),
      ).toEqual(["core.dashboard.read"]);
    });

    it("writes a trial subscription and tenant_modules matching the plan (incl. core)", async () => {
      const a = await prov({ planCode: "starter" });
      const b = await prov({ planCode: "business" });
      for (const [tenantId, expected] of [
        [a.tenantId, ["attendance", "core", "hrm"]],
        [b.tenantId, ["attendance", "core", "hrm", "payroll", "reports"]],
      ] as const) {
        await withTenant(
          tenantId,
          async (tx) => {
            const subs = await tx.select().from(subscriptions);
            expect(subs).toHaveLength(1);
            expect(subs[0]!.status).toBe("trial");
            expect(subs[0]!.trialEndsAt).not.toBeNull();
            const tm = await tx.select().from(tenantModules);
            expect(tm.map((x) => x.moduleCode).sort()).toEqual([...expected]);
            expect(tm.every((x) => x.enabled)).toBe(true);
          },
          t.appDb,
        );
      }
    });

    it("writes a tenant.provisioned audit row", async () => {
      const { tenantId, ownerUserId } = await prov();
      const rows = await withTenant(
        tenantId,
        (tx) => tx.select().from(auditLogs).where(eq(auditLogs.action, "tenant.provisioned")),
        t.appDb,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        tenantId,
        actorUserId: ownerUserId,
        entityType: "tenant",
        entityId: tenantId,
        ip: "10.0.0.1",
      });
    });

    it("gives two tenants independent role rows", async () => {
      const a = await prov();
      const b = await prov();
      const ra = (await rolesOf(a.tenantId)).find((r) => r.key === "employee")!;
      const rb = (await rolesOf(b.tenantId)).find((r) => r.key === "employee")!;
      expect(ra.id).not.toBe(rb.id);
      await withTenant(
        a.tenantId,
        (tx) =>
          tx.insert(rolePermissions).values({
            tenantId: a.tenantId,
            roleId: ra.id,
            permissionCode: "core.audit.read",
            scope: "all",
          }),
        t.appDb,
      );
      expect((await permsOf(a.tenantId, "employee")).map((p) => p.permissionCode)).toContain(
        "core.audit.read",
      );
      const bCodes = (await permsOf(b.tenantId, "employee")).map((p) => p.permissionCode);
      expect(bCodes).not.toContain("core.audit.read");
      expect([...bCodes].sort()).toEqual([
        "core.dashboard.read",
        "hrm.department.read",
        "hrm.designation.read",
        "hrm.document.read",
        "hrm.employee.read",
        "hrm.holiday.read",
        "hrm.leave.apply",
        "hrm.leave.read",
      ]);
    });

    it("tenant B's context sees none of tenant A's provisioned rows", async () => {
      const a = await prov();
      const b = await prov();
      await withTenant(
        b.tenantId,
        async (tx) => {
          for (const table of [
            tenantProfiles,
            branches,
            roles,
            rolePermissions,
            memberships,
            membershipRoles,
            subscriptions,
            tenantModules,
            auditLogs,
          ]) {
            const rows = (await tx.select().from(table)) as { tenantId: string }[];
            expect(rows.length).toBeGreaterThan(0);
            expect(rows.every((r) => r.tenantId === b.tenantId)).toBe(true);
            expect(rows.some((r) => r.tenantId === a.tenantId)).toBe(false);
          }
        },
        t.appDb,
      );
    });

    it("rolls back everything when a failure happens after the roles step", async () => {
      const before = await countTenants();
      const ownerUserId = await mkUser("rollback");
      let seenTenantId = "";
      const err = await rejection(
        provisionTenant(
          t.appDb,
          { name: "Rollback Co", ownerUserId, planCode: "starter", ip: "1.1.1.1" },
          {
            afterRoles: async (tx) => {
              const [row] = await tx.select().from(roles);
              seenTenantId = row!.tenantId;
              expect(await tx.select().from(roles)).toHaveLength(11);
              throw new Error("injected");
            },
          },
        ),
      );
      expect((err as Error).message).toBe("injected");
      expect(await countTenants()).toBe(before);
      expect(seenTenantId).not.toBe("");
      await withTenant(
        seenTenantId,
        async (tx) => {
          for (const table of [
            tenantProfiles,
            branches,
            roles,
            rolePermissions,
            memberships,
            membershipRoles,
            subscriptions,
            tenantModules,
            auditLogs,
          ]) {
            expect(await tx.select().from(table)).toHaveLength(0);
          }
        },
        t.appDb,
      );
    });

    it.each(["afterMemberships", "beforeAudit"] as const)(
      "rolls back everything when a failure happens at the %s step",
      async (hook) => {
        const before = await countTenants();
        const ownerUserId = await mkUser("rollback2");
        let seenTenantId = "";
        const tables = [
          tenantProfiles,
          branches,
          roles,
          rolePermissions,
          memberships,
          membershipRoles,
          subscriptions,
          tenantModules,
          auditLogs,
        ] as const;
        const err = await rejection(
          provisionTenant(
            t.appDb,
            { name: "Late Rollback", ownerUserId, planCode: "starter", ip: "1.1.1.1" },
            {
              [hook]: async (tx: Tx) => {
                const [row] = await tx.select().from(roles);
                seenTenantId = row!.tenantId;
                // Rows really are present at this point, so the later emptiness check is meaningful.
                for (const table of [
                  tenantProfiles,
                  branches,
                  roles,
                  rolePermissions,
                  memberships,
                  membershipRoles,
                  subscriptions,
                ]) {
                  expect((await tx.select().from(table)).length).toBeGreaterThan(0);
                }
                if (hook === "beforeAudit") {
                  expect((await tx.select().from(tenantModules)).length).toBeGreaterThan(0);
                }
                throw new Error("injected-late");
              },
            },
          ),
        );
        expect((err as Error).message).toBe("injected-late");
        expect(await countTenants()).toBe(before);
        expect(
          await t.migratorDb.select().from(tenants).where(eq(tenants.id, seenTenantId)),
        ).toHaveLength(0);
        await withTenant(
          seenTenantId,
          async (tx) => {
            for (const table of tables) {
              expect(await tx.select().from(table)).toHaveLength(0);
            }
          },
          t.appDb,
        );
      },
    );

    it("rejects an unknown owner (NotFound) and a disabled owner (Forbidden) with zero rows", async () => {
      const before = await countTenants();
      expect(
        await rejection(provisionTenant(t.appDb, input({ ownerUserId: newId() }) as never)),
      ).toBeInstanceOf(NotFoundError);
      const disabled = await mkUser("disabled");
      await t.migratorDb.update(users).set({ status: "disabled" }).where(eq(users.id, disabled));
      const err = await rejection(provisionTenant(t.appDb, input({ ownerUserId: disabled }) as never));
      expect(err).toBeInstanceOf(ForbiddenError);
      expect((err as ForbiddenError).code).toBe("USER_NOT_ACTIVE");
      expect(await countTenants()).toBe(before);
    });

    it("provisions an owner whose email is not yet verified", async () => {
      const r = await prov();
      expect(r.tenantId).toBeTruthy();
    });

    it("concurrent creations with the same name all succeed with distinct slugs", async () => {
      const owners = await Promise.all([1, 2, 3, 4].map((i) => mkUser(`conc${i}`)));
      const results = await Promise.all(
        owners.map((ownerUserId) =>
          provisionTenant(t.appDb, input({ name: "Race Co", ownerUserId }) as never),
        ),
      );
      const rows = await t.migratorDb
        .select({ slug: tenants.slug })
        .from(tenants)
        .where(eq(tenants.name, "Race Co"));
      expect(results).toHaveLength(4);
      expect(new Set(rows.map((r) => r.slug)).size).toBe(4);
    });

    it("falls back to 'business' for a name with no slug characters", async () => {
      const { tenantId } = await prov({ name: "!!!" });
      const [row] = await t.migratorDb.select().from(tenants).where(eq(tenants.id, tenantId));
      expect(row!.slug).toMatch(/^business(-[a-z0-9]+)?$/);
    });

    it("re-seeding does not touch tenant rows", async () => {
      const { tenantId } = await prov();
      const snap = () =>
        withTenant(
          tenantId,
          async (tx) => ({
            roles: await tx.select().from(roles),
            rp: await tx.select().from(rolePermissions),
            tm: await tx.select().from(tenantModules),
          }),
          t.appDb,
        );
      const before = await snap();
      await seedCatalogs(t.migratorDb);
      expect(await snap()).toEqual(before);
    });

    it("exported catalog and templates are frozen", () => {
      expect(Object.isFrozen(roleTemplates)).toBe(true);
      expect(Object.isFrozen(roleTemplates[0])).toBe(true);
      expect(Object.isFrozen(roleTemplates[0]!.permissions)).toBe(true);
      expect(Object.isFrozen(allPermissions)).toBe(true);
      expect(Object.isFrozen(corePermissions[0])).toBe(true);
    });

    it("rejects an unknown or inactive plan, and an invalid name, with zero rows written", async () => {
      const before = await countTenants();
      const ownerUserId = await mkUser("bad");
      expect(
        await rejection(provisionTenant(t.appDb, input({ ownerUserId, planCode: "nope" }) as never)),
      ).toBeInstanceOf(NotFoundError);
      expect(
        await rejection(provisionTenant(t.appDb, input({ ownerUserId, planCode: "enterprise" }) as never)),
      ).toBeInstanceOf(NotFoundError);
      for (const name of ["a", "  x ", "n".repeat(121)]) {
        expect(
          await rejection(provisionTenant(t.appDb, input({ ownerUserId, name }) as never)),
        ).toBeInstanceOf(ValidationError);
      }
      expect(await countTenants()).toBe(before);
    });

    it("handles slug collisions with a suffix", async () => {
      const a = await prov({ name: "Same Name" });
      const b = await prov({ name: "Same Name" });
      const rows = await t.migratorDb
        .select({ id: tenants.id, slug: tenants.slug })
        .from(tenants)
        .where(and(eq(tenants.name, "Same Name")));
      const slugA = rows.find((r) => r.id === a.tenantId)!.slug!;
      const slugB = rows.find((r) => r.id === b.tenantId)!.slug!;
      expect(slugA).toBe("same-name");
      expect(slugB).not.toBe(slugA);
      expect(slugB).toMatch(/^same-name-[a-z0-9]+$/);
    });
  });

  describe("createBusiness", () => {
    it("provisions on the starter plan", async () => {
      const userId = await mkUser("biz");
      const { tenantId, membershipId } = await createBusiness(t.appDb, {
        userId,
        name: "Biz One",
        ip: "2.2.2.2",
        requestId: "r1",
      });
      const subs = await withTenant(
        tenantId,
        (tx) => tx.select().from(subscriptions),
        t.appDb,
      );
      const [plan] = await t.migratorDb.select().from(plans).where(eq(plans.id, subs[0]!.planId));
      expect(plan!.code).toBe("starter");
      expect(membershipId).toBeTruthy();
    });

    it("throttles per user: 5 per 24 h, the 6th is RateLimitedError; other users unaffected", async () => {
      const userId = await mkUser("bizthrottle");
      for (let i = 0; i < 5; i++) {
        await createBusiness(t.appDb, { userId, name: `Throttle ${i}`, ip: "2.2.2.3" });
      }
      const err = await rejection(createBusiness(t.appDb, { userId, name: "Throttle 6", ip: "2.2.2.3" }));
      expect(err).toBeInstanceOf(RateLimitedError);
      const other = await mkUser("bizthrottle2");
      await expect(createBusiness(t.appDb, { userId: other, name: "Fine", ip: "2.2.2.3" })).resolves.toHaveProperty("tenantId");
    });
  });
});
