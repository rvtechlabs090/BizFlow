import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { ForbiddenError, UnauthenticatedError } from "@/lib/errors";
import {
  memberships,
  membershipRoles,
  rolePermissions,
  roles,
  subscriptions,
  tenantModules,
  users,
} from "@/modules/core/db/schema";
import { corePermissions } from "@/modules/core/authz/catalog";
import { createSession } from "@/modules/core/auth/session";
import { provisionTenant } from "@/modules/core/tenancy/provisioning";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import { updateTenantStatus } from "@/modules/core/tenancy/status";
import {
  CONTEXT_CACHE_TTL_MS,
  ContextCache,
  invalidateMembershipCache,
  invalidateTenantCache,
} from "@/modules/core/tenancy/contextCache";
import { loadRequestContext } from "@/modules/core/tenancy/loadContext";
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
      expect([...ctx.permissions.keys()].sort()).toEqual(corePermissions.map((p) => p.code).sort());
      expect([...ctx.permissions.values()].every((s) => s === "all")).toBe(true);
      expect([...ctx.enabledModules].sort()).toEqual(["attendance", "core", "hrm"]);
    });

    it("exposes memberships.employee_id", async () => {
      const { tenantId } = await prov();
      const m = await addMember(tenantId, [await roleId(tenantId, "employee")]);
      const employeeId = newId();
      await asTenant(t.migratorDb, tenantId, (tx) =>
        tx.update(memberships).set({ employeeId }).where(eq(memberships.id, m.membershipId)),
      );
      const ctx = await loadRequestContext(t.appDb, await session(m.userId, tenantId), meta, {
        cache: new ContextCache(),
      });
      expect(ctx.employeeId).toBe(employeeId);
    });

    it("Employee-template user has only core.dashboard.read", async () => {
      const { tenantId } = await prov();
      const m = await addMember(tenantId, [await roleId(tenantId, "employee")]);
      const ctx = await loadRequestContext(t.appDb, await session(m.userId, tenantId), meta, {
        cache: new ContextCache(),
      });
      expect([...ctx.permissions.keys()]).toEqual(["core.dashboard.read"]);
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
      const cache = new ContextCache();
      await loadRequestContext(t.appDb, token, meta, { cache });
      await loadRequestContext(t.appDb, token, meta, { cache }); // warm
      await updateTenantStatus(t.appDb, tenantId, "suspended", cache);
      const err = await rejection(loadRequestContext(t.appDb, token, meta, { cache }));
      expect((err as ForbiddenError).code).toBe("TENANT_INACTIVE");
      await updateTenantStatus(t.appDb, tenantId, "active", cache);
      await expect(loadRequestContext(t.appDb, token, meta, { cache })).resolves.toBeTruthy();
    });

    it("disabled membership fails the next request after invalidateMembershipCache", async () => {
      const { tenantId } = await prov();
      const m = await addMember(tenantId, [await roleId(tenantId, "employee")]);
      const token = await session(m.userId, tenantId);
      const cache = new ContextCache();
      await loadRequestContext(t.appDb, token, meta, { cache });
      await asTenant(t.migratorDb, tenantId, (tx) =>
        tx.update(memberships).set({ status: "disabled" }).where(eq(memberships.id, m.membershipId)),
      );
      invalidateMembershipCache(m.membershipId, cache);
      const err = await rejection(loadRequestContext(t.appDb, token, meta, { cache }));
      expect((err as ForbiddenError).code).toBe("NO_MEMBERSHIP");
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
      expect(first.permissions.size).toBe(corePermissions.length);

      // Role change by a code path that forgot to invalidate.
      const owner = await roleId(tenantId, "owner");
      const employee = await roleId(tenantId, "employee");
      await asTenant(t.migratorDb, tenantId, async (tx) => {
        await tx.delete(membershipRoles).where(and(eq(membershipRoles.membershipId, m.membershipId), eq(membershipRoles.roleId, owner)));
        await tx.insert(membershipRoles).values({ tenantId, membershipId: m.membershipId, roleId: employee });
      });

      now += CONTEXT_CACHE_TTL_MS - 1;
      expect((await loadRequestContext(t.appDb, token, meta, { cache })).permissions.size).toBe(corePermissions.length);
      now += 2;
      expect([...(await loadRequestContext(t.appDb, token, meta, { cache })).permissions.keys()]).toEqual([
        "core.dashboard.read",
      ]);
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
