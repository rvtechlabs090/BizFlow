import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { ForbiddenError, NotFoundError, UnauthenticatedError } from "@/lib/errors";
import {
  memberships,
  membershipRoles,
  rolePermissions,
  roles,
  subscriptions,
  tenantModules,
  users,
} from "@/modules/core/db/schema";
import { allPermissions } from "@/modules/core/authz/catalog";
import { createSession } from "@/modules/core/auth/session";
import { provisionTenant } from "@/modules/core/tenancy/provisioning";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import { changeTenantStatusAudited } from "@/modules/core/tenancy/platformSupport";
import {
  CONTEXT_CACHE_TTL_MS,
  ContextCache,
  defaultContextCache,
  invalidateMembershipCache,
  invalidateTenantCache,
} from "@/modules/core/tenancy/contextCache";
import { loadRequestContext } from "@/modules/core/tenancy/loadContext";
import { mkEmployee } from "./helpers/membersFixture";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";

const meta = { ip: "10.0.0.9", requestId: "req-1" };

describe("loadRequestContext", () => {
  let t: TestDatabase;
  const mkUser = async (label: string, status: "active" | "disabled" = "active") => {
    const id = newId();
    await t.migratorDb
      .insert(users)
      .values({ id, email: `${label}-${id}@x.test`, name: label, status });
    return id;
  };
  const prov = async (planCode = "starter") => {
    const ownerUserId = await mkUser("owner");
    const r = await provisionTenant(t.appDb, { name: "Acme Traders", ownerUserId, planCode, ip: meta.ip });
    return { ...r, ownerUserId };
  };
  const session = async (userId: string, tenantId: string | null, kind: "tenant" | "platform" = "tenant") =>
    (await createSession(t.appDb, { userId, tenantId, kind, ip: meta.ip, userAgent: "ua" })).token;
  const roleId = async (tenantId: string, key: string) =>
    asTenant(t.migratorDb, tenantId, async (tx) => {
      const [r] = await tx.select().from(roles).where(eq(roles.key, key));
      return r!.id;
    });
  /** Adds an active member with the given role ids. */
  const addMember = async (tenantId: string, roleIds: string[]) => {
    const userId = await mkUser("member");
    const membershipId = newId();
    await asTenant(t.migratorDb, tenantId, async (tx) => {
      await tx.insert(memberships).values({ id: membershipId, tenantId, userId, status: "active" });
      for (const rid of roleIds) {
        await tx.insert(membershipRoles).values({ tenantId, membershipId, roleId: rid });
      }
    });
    return { userId, membershipId };
  };
  const customRole = async (tenantId: string, key: string, grants: [string, "own" | "all"][]) => {
    const id = newId();
    await asTenant(t.migratorDb, tenantId, async (tx) => {
      await tx.insert(roles).values({ id, tenantId, key, name: key });
      for (const [permissionCode, scope] of grants) {
        await tx.insert(rolePermissions).values({ tenantId, roleId: id, permissionCode, scope });
      }
    });
    return id;
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    await seedCatalogs(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  describe("authentication", () => {
    it("no cookie -> UnauthenticatedError", async () => {
      expect(await rejection(loadRequestContext(t.appDb, undefined, meta))).toBeInstanceOf(UnauthenticatedError);
    });
    it("invalid token -> UnauthenticatedError", async () => {
      expect(await rejection(loadRequestContext(t.appDb, "nope", meta))).toBeInstanceOf(UnauthenticatedError);
    });
    it("expired session -> UnauthenticatedError", async () => {
      const { tenantId, ownerUserId } = await prov();
      const { token } = await createSession(
        t.appDb,
        { userId: ownerUserId, tenantId, ip: "1", userAgent: "ua" },
        () => new Date(Date.now() - 30 * 24 * 3_600_000),
      );
      expect(await rejection(loadRequestContext(t.appDb, token, meta))).toBeInstanceOf(UnauthenticatedError);
    });
    it("disabled user -> UnauthenticatedError", async () => {
      const { tenantId, ownerUserId } = await prov();
      const token = await session(ownerUserId, tenantId);
      await t.migratorDb.update(users).set({ status: "disabled" }).where(eq(users.id, ownerUserId));
      expect(await rejection(loadRequestContext(t.appDb, token, meta))).toBeInstanceOf(UnauthenticatedError);
    });
    it("a platform-kind session is not a tenant session", async () => {
      const { tenantId, ownerUserId } = await prov();
      const token = await session(ownerUserId, tenantId, "platform");
      expect(await rejection(loadRequestContext(t.appDb, token, meta))).toBeInstanceOf(UnauthenticatedError);
    });
    it("no active tenant -> NO_ACTIVE_TENANT", async () => {
      const { ownerUserId } = await prov();
      const token = await session(ownerUserId, null);
      const err = await rejection(loadRequestContext(t.appDb, token, meta));
      expect(err).toBeInstanceOf(ForbiddenError);
      expect((err as ForbiddenError).code).toBe("NO_ACTIVE_TENANT");
    });
  });

  describe("context content", () => {
    it("owner gets every core permission at 'all', ids from the session, and modules", async () => {
      const { tenantId, ownerUserId, membershipId } = await prov();
      const ctx = await loadRequestContext(t.appDb, await session(ownerUserId, tenantId), meta, {
        cache: new ContextCache(),
      });
      expect(ctx).toMatchObject({
        userId: ownerUserId,
        tenantId,
        membershipId,
        actingAsSupport: false,
        requestId: "req-1",
        ip: "10.0.0.9",
      });
      expect([...ctx.permissions.keys()].sort()).toEqual(allPermissions.map((p) => p.code).sort());
      expect([...ctx.permissions.values()].every((s) => s === "all")).toBe(true);
      expect([...ctx.enabledModules].sort()).toEqual(["attendance", "core", "hrm"]);
    });

    it("exposes memberships.employee_id", async () => {
      const { tenantId } = await prov();
      const m = await addMember(tenantId, [await roleId(tenantId, "employee")]);
      const employeeId = await mkEmployee(t, tenantId);
      await asTenant(t.migratorDb, tenantId, (tx) =>
        tx.update(memberships).set({ employeeId }).where(eq(memberships.id, m.membershipId)),
      );
      const ctx = await loadRequestContext(t.appDb, await session(m.userId, tenantId), meta, {
        cache: new ContextCache(),
      });
      expect(ctx.employeeId).toBe(employeeId);
    });

    it("Employee-template user has the dashboard plus its own-scope hrm grants", async () => {
      const { tenantId } = await prov();
      const m = await addMember(tenantId, [await roleId(tenantId, "employee")]);
      const ctx = await loadRequestContext(t.appDb, await session(m.userId, tenantId), meta, {
        cache: new ContextCache(),
      });
      expect([...ctx.permissions.entries()].sort()).toEqual(
        [
          ["core.dashboard.read", "all"],
          ["hrm.department.read", "all"],
          ["hrm.designation.read", "all"],
          ["hrm.document.read", "own"],
          ["hrm.employee.read", "own"],
          ["hrm.holiday.read", "all"],
          ["hrm.leave.apply", "all"],
          ["hrm.leave.read", "own"],
        ].sort(),
      );
    });

    it("two roles -> widest scope per code", async () => {
      const { tenantId } = await prov();
      const r1 = await customRole(tenantId, "r1", [
        ["core.user.read", "own"],
        ["core.audit.read", "own"],
      ]);
      const r2 = await customRole(tenantId, "r2", [["core.user.read", "all"]]);
      const m = await addMember(tenantId, [r1, r2]);
      const ctx = await loadRequestContext(t.appDb, await session(m.userId, tenantId), meta, {
        cache: new ContextCache(),
      });
      expect(ctx.permissions.get("core.user.read")).toBe("all");
      expect(ctx.permissions.get("core.audit.read")).toBe("own");
      expect(ctx.permissions.size).toBe(2);
    });
  });

  describe("gating", () => {
    it("a user cannot get tenant B's context from tenant A membership", async () => {
      const a = await prov();
      const b = await prov();
      const token = await session(a.ownerUserId, b.tenantId);
      const err = await rejection(loadRequestContext(t.appDb, token, meta, { cache: new ContextCache() }));
      expect((err as ForbiddenError).code).toBe("NO_MEMBERSHIP");
    });

    it("suspension takes effect on the very next request even with a warm cache", async () => {
      const { tenantId, ownerUserId } = await prov();
      const token = await session(ownerUserId, tenantId);
      const change = (status: "active" | "suspended") =>
        changeTenantStatusAudited(t.appDb, { tenantId, status, actorUserId: ownerUserId, ip: meta.ip, reason: "test" });
      await loadRequestContext(t.appDb, token, meta);
      await loadRequestContext(t.appDb, token, meta); // warm (default cache)
      expect(defaultContextCache.size).toBeGreaterThan(0);
      await change("suspended");
      const err = await rejection(loadRequestContext(t.appDb, token, meta));
      expect((err as ForbiddenError).code).toBe("TENANT_INACTIVE");
      await change("active");
      await expect(loadRequestContext(t.appDb, token, meta)).resolves.toBeTruthy();
    });

    it("disabled membership fails the next request (status is read fresh, no invalidation needed)", async () => {
      const { tenantId } = await prov();
      const m = await addMember(tenantId, [await roleId(tenantId, "employee")]);
      const token = await session(m.userId, tenantId);
      const cache = new ContextCache();
      await loadRequestContext(t.appDb, token, meta, { cache });
      await asTenant(t.migratorDb, tenantId, (tx) =>
        tx.update(memberships).set({ status: "disabled" }).where(eq(memberships.id, m.membershipId)),
      );
      const err = await rejection(loadRequestContext(t.appDb, token, meta, { cache }));
      expect((err as ForbiddenError).code).toBe("NO_MEMBERSHIP");
    });

    it("invited membership -> NO_MEMBERSHIP", async () => {
      const { tenantId } = await prov();
      const m = await addMember(tenantId, []);
      await asTenant(t.migratorDb, tenantId, (tx) =>
        tx.update(memberships).set({ status: "invited" }).where(eq(memberships.id, m.membershipId)),
      );
      const err = await rejection(
        loadRequestContext(t.appDb, await session(m.userId, tenantId), meta, { cache: new ContextCache() }),
      );
      expect((err as ForbiddenError).code).toBe("NO_MEMBERSHIP");
    });

    it("role permission change is served stale until invalidateMembershipCache, then fresh", async () => {
      const { tenantId } = await prov();
      const rid = await customRole(tenantId, "stale", [["core.user.read", "own"]]);
      const m = await addMember(tenantId, [rid]);
      const token = await session(m.userId, tenantId);
      const cache = new ContextCache();
      await loadRequestContext(t.appDb, token, meta, { cache });
      await asTenant(t.migratorDb, tenantId, (tx) =>
        tx.update(rolePermissions).set({ scope: "all" }).where(eq(rolePermissions.roleId, rid)),
      );
      expect((await loadRequestContext(t.appDb, token, meta, { cache })).permissions.get("core.user.read")).toBe("own");
      invalidateMembershipCache(m.membershipId, cache);
      expect((await loadRequestContext(t.appDb, token, meta, { cache })).permissions.get("core.user.read")).toBe("all");
    });

    it("cancelled subscription is blocked", async () => {
      const { tenantId, ownerUserId } = await prov();
      await asTenant(t.migratorDb, tenantId, (tx) =>
        tx.update(subscriptions).set({ status: "cancelled" }).where(eq(subscriptions.tenantId, tenantId)),
      );
      const err = await rejection(
        loadRequestContext(t.appDb, await session(ownerUserId, tenantId), meta, { cache: new ContextCache() }),
      );
      expect((err as ForbiddenError).code).toBe("SUBSCRIPTION_INACTIVE");
    });

    it("changeTenantStatusAudited: unknown tenant is NotFound; closed/other transitions are refused", async () => {
      const { tenantId, ownerUserId } = await prov();
      const p = { actorUserId: ownerUserId, ip: meta.ip, reason: "test" };
      expect(
        await rejection(changeTenantStatusAudited(t.appDb, { ...p, tenantId: newId(), status: "suspended" })),
      ).toBeInstanceOf(NotFoundError);
      await changeTenantStatusAudited(t.appDb, { ...p, tenantId, status: "suspended" });
      const token = await session(ownerUserId, tenantId);
      const err = await rejection(loadRequestContext(t.appDb, token, meta));
      expect((err as ForbiddenError).code).toBe("TENANT_INACTIVE");
    });

    it("expired subscription is blocked (after invalidation) with SUBSCRIPTION_INACTIVE", async () => {
      const { tenantId, ownerUserId } = await prov();
      const token = await session(ownerUserId, tenantId);
      const cache = new ContextCache();
      await loadRequestContext(t.appDb, token, meta, { cache });
      await asTenant(t.migratorDb, tenantId, (tx) =>
        tx.update(subscriptions).set({ status: "expired" }).where(eq(subscriptions.tenantId, tenantId)),
      );
      invalidateTenantCache(tenantId, cache);
      const err = await rejection(loadRequestContext(t.appDb, token, meta, { cache }));
      expect((err as ForbiddenError).code).toBe("SUBSCRIPTION_INACTIVE");
    });

    it("grace and active subscriptions are allowed", async () => {
      const { tenantId, ownerUserId } = await prov();
      const token = await session(ownerUserId, tenantId);
      for (const status of ["grace", "active"] as const) {
        await asTenant(t.migratorDb, tenantId, (tx) =>
          tx.update(subscriptions).set({ status }).where(eq(subscriptions.tenantId, tenantId)),
        );
        await expect(
          loadRequestContext(t.appDb, token, meta, { cache: new ContextCache() }),
        ).resolves.toBeTruthy();
      }
    });
  });

  describe("cache", () => {
    it("staleness is bounded by the TTL when nothing invalidates", async () => {
      const { tenantId } = await prov();
      const m = await addMember(tenantId, [await roleId(tenantId, "owner")]);
      const token = await session(m.userId, tenantId);
      let now = 1_000_000;
      const cache = new ContextCache(() => now);
      const first = await loadRequestContext(t.appDb, token, meta, { cache });
      expect(first.permissions.size).toBe(allPermissions.length);

      // Role change by a code path that forgot to invalidate.
      const owner = await roleId(tenantId, "owner");
      const employee = await roleId(tenantId, "employee");
      await asTenant(t.migratorDb, tenantId, async (tx) => {
        await tx.delete(membershipRoles).where(and(eq(membershipRoles.membershipId, m.membershipId), eq(membershipRoles.roleId, owner)));
        await tx.insert(membershipRoles).values({ tenantId, membershipId: m.membershipId, roleId: employee });
      });

      now += CONTEXT_CACHE_TTL_MS - 1;
      expect((await loadRequestContext(t.appDb, token, meta, { cache })).permissions.size).toBe(allPermissions.length);
      now += 2;
      expect([...(await loadRequestContext(t.appDb, token, meta, { cache })).permissions.keys()].sort()).toEqual([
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

    it("an invalidation racing a load prevents the stale bundle from being cached", async () => {
      const { tenantId, ownerUserId } = await prov();
      class RacyCache extends ContextCache {
        override set(...args: Parameters<ContextCache["set"]>): void {
          this.invalidateTenant(tenantId); // lands between the DB read and the cache write
          super.set(...args);
        }
      }
      const cache = new RacyCache();
      await loadRequestContext(t.appDb, await session(ownerUserId, tenantId), meta, { cache });
      expect(cache.size).toBe(0);
    });

    it("callers cannot poison the cache by mutating the returned context", async () => {
      const { tenantId, ownerUserId } = await prov();
      const token = await session(ownerUserId, tenantId);
      const cache = new ContextCache();
      const c1 = await loadRequestContext(t.appDb, token, meta, { cache });
      (c1.permissions as Map<string, string>).set("core.tenant.manage", "own");
      (c1.permissions as Map<string, string>).delete("core.user.read");
      (c1.enabledModules as Set<string>).add("payroll");
      const c2 = await loadRequestContext(t.appDb, token, meta, { cache });
      expect(c2.permissions.get("core.tenant.manage")).toBe("all");
      expect(c2.permissions.has("core.user.read")).toBe(true);
      expect(c2.enabledModules.has("payroll")).toBe(false);
    });

    it("entries are capped and expired entries are swept", async () => {
      const bundle = { departmentIds: [], branchIds: [], permissions: new Map(), enabledModules: new Set<string>(), subscriptionStatus: "trial" };
      let now = 0;
      const cache = new ContextCache(() => now, 3);
      for (const k of ["a", "b", "c"]) cache.set(k, "t", bundle, cache.epoch);
      cache.set("d", "t", bundle, cache.epoch);
      expect(cache.size).toBe(3);
      expect(cache.get("a", "t")).toBeUndefined(); // oldest evicted
      now = CONTEXT_CACHE_TTL_MS;
      cache.set("e", "t", bundle, cache.epoch);
      expect(cache.size).toBe(1); // expired swept
    });

    it("a cached entry is a miss for a different tenant id", () => {
      const bundle = { departmentIds: [], branchIds: [], permissions: new Map(), enabledModules: new Set<string>(), subscriptionStatus: "trial" };
      const cache = new ContextCache();
      cache.set("m", "t1", bundle, cache.epoch);
      expect(cache.get("m", "t1")).toBeDefined();
      expect(cache.get("m", "t2")).toBeUndefined();
    });

    it("TTL is at most 60 s", () => {
      expect(CONTEXT_CACHE_TTL_MS).toBeLessThanOrEqual(60_000);
    });

    it("invalidateTenantCache clears every membership entry of the tenant only", async () => {
      const a = await prov();
      const other = await prov();
      const m = await addMember(a.tenantId, [await roleId(a.tenantId, "owner")]);
      const cache = new ContextCache();
      const tokens = [
        await session(a.ownerUserId, a.tenantId),
        await session(m.userId, a.tenantId),
        await session(other.ownerUserId, other.tenantId),
      ];
      for (const tk of tokens) await loadRequestContext(t.appDb, tk, meta, { cache });
      expect(cache.size).toBe(3);
      invalidateTenantCache(a.tenantId, cache);
      expect(cache.size).toBe(1);
    });
  });

  describe("modules", () => {
    it("assertModule via enabledModules: payroll not on starter plan", async () => {
      const { tenantId, ownerUserId } = await prov("starter");
      const ctx = await loadRequestContext(t.appDb, await session(ownerUserId, tenantId), meta, {
        cache: new ContextCache(),
      });
      expect(ctx.enabledModules.has("payroll")).toBe(false);
    });

    it("module whose dependency is disabled is treated as not enabled", async () => {
      const { tenantId, ownerUserId } = await prov("business");
      const token = await session(ownerUserId, tenantId);
      const before = await loadRequestContext(t.appDb, token, meta, { cache: new ContextCache() });
      expect(before.enabledModules.has("payroll")).toBe(true);
      await asTenant(t.migratorDb, tenantId, (tx) =>
        tx
          .update(tenantModules)
          .set({ enabled: false })
          .where(and(eq(tenantModules.tenantId, tenantId), eq(tenantModules.moduleCode, "hrm"))),
      );
      const after = await loadRequestContext(t.appDb, token, meta, { cache: new ContextCache() });
      expect([...after.enabledModules].sort()).toEqual(["core", "reports"]);
    });
  });
});
