import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { desc, eq, sql } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { ConflictError, ForbiddenError, NotFoundError, UnauthenticatedError, ValidationError } from "@/lib/errors";
import {
  createMemoryMailer,
  createSession,
  hashPassword,
  loadRequestContext,
  login,
  resetPassword,
  seedCatalogs,
  type SessionKind,
} from "@/modules/core";
import {
  createPlatformAdmin,
  listTenants,
  platformLogin,
  reissuePlatformAdminLink,
  resolvePlatformActor,
  setTenantStatus,
  type PlatformActor,
} from "@/modules/platform";
import {
  memberships,
  platformAdmins,
  tenants,
  platformAuditLogs,
  users,
} from "@/modules/core/db/schema";
import { provisionTenant } from "@/modules/core/tenancy/provisioning";
import { ContextCache } from "@/modules/core/tenancy/contextCache";
import { changeTenantStatusAudited } from "@/modules/core";
import { asTenant, createTestDatabase, pgCode, rejection, type TestDatabase } from "./helpers/db";

const meta = { ip: "10.9.0.1", requestId: "req-platform" };
const PASSWORD = "Correct-Horse-Battery-9";

describe("platform admin", () => {
  let t: TestDatabase;

  const mkUser = async (label: string, opts: { password?: boolean } = {}) => {
    const id = newId();
    await t.migratorDb.insert(users).values({
      id,
      email: `${label}-${id}@x.test`,
      name: label,
      emailVerifiedAt: new Date(),
      passwordHash: opts.password === false ? null : await hashPassword(PASSWORD),
    });
    return id;
  };
  const mkPlatformUser = async (role: "super_admin" | "admin" | "support") => {
    const id = await mkUser(`pa-${role}`);
    await t.migratorDb.insert(platformAdmins).values({ userId: id, platformRole: role });
    return id;
  };
  const session = async (userId: string, kind: SessionKind, tenantId: string | null = null) =>
    (await createSession(t.appDb, { userId, tenantId, kind, ip: meta.ip, userAgent: "ua" })).token;
  const actorFor = async (role: "super_admin" | "admin" | "support"): Promise<PlatformActor> => {
    const userId = await mkPlatformUser(role);
    return resolvePlatformActor(t.appDb, await session(userId, "platform"), meta);
  };
  const prov = async (name: string) => {
    const ownerUserId = await mkUser("owner");
    const r = await provisionTenant(t.appDb, { name, ownerUserId, planCode: "starter", ip: meta.ip });
    return { ...r, ownerUserId };
  };
  const addMembers = async (tenantId: string, n: number, status: "active" | "disabled" = "active") => {
    for (let i = 0; i < n; i++) {
      const userId = await mkUser(`emp-${i}`);
      await asTenant(t.migratorDb, tenantId, async (tx) => {
        await tx.insert(memberships).values({ id: newId(), tenantId, userId, status });
      });
    }
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    await seedCatalogs(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  describe("resolvePlatformActor", () => {
    it("resolves a platform session of a platform admin", async () => {
      const userId = await mkPlatformUser("admin");
      const a = await resolvePlatformActor(t.appDb, await session(userId, "platform"), meta);
      expect(a).toEqual({ userId, platformRole: "admin", ip: meta.ip, requestId: meta.requestId });
    });
    it("rejects a tenant-kind session, even of a platform admin", async () => {
      const userId = await mkPlatformUser("super_admin");
      const err = await rejection(resolvePlatformActor(t.appDb, await session(userId, "tenant"), meta));
      expect(err).toBeInstanceOf(UnauthenticatedError);
    });
    it("rejects a platform-kind session of a user without a platform role", async () => {
      const userId = await mkUser("plain");
      const err = await rejection(resolvePlatformActor(t.appDb, await session(userId, "platform"), meta));
      expect(err).toBeInstanceOf(ForbiddenError);
      expect((err as ForbiddenError).code).toBe("PLATFORM_FORBIDDEN");
    });
    it("rejects an inactive platform admin, a disabled user, and a missing token", async () => {
      const inactive = await mkPlatformUser("admin");
      await t.migratorDb.update(platformAdmins).set({ isActive: false }).where(eq(platformAdmins.userId, inactive));
      const e1 = await rejection(resolvePlatformActor(t.appDb, await session(inactive, "platform"), meta));
      expect((e1 as ForbiddenError).code).toBe("PLATFORM_FORBIDDEN");

      const disabled = await mkPlatformUser("admin");
      const tok = await session(disabled, "platform");
      await t.migratorDb.update(users).set({ status: "disabled" }).where(eq(users.id, disabled));
      expect(await rejection(resolvePlatformActor(t.appDb, tok, meta))).toBeInstanceOf(UnauthenticatedError);

      expect(await rejection(resolvePlatformActor(t.appDb, undefined, meta))).toBeInstanceOf(UnauthenticatedError);
    });
    it("a platform session cannot be used as a tenant session", async () => {
      const { tenantId, ownerUserId } = await prov("Cross Kind Co");
      await t.migratorDb.insert(platformAdmins).values({ userId: ownerUserId, platformRole: "admin" });
      const tok = await session(ownerUserId, "platform", tenantId);
      expect(await rejection(loadRequestContext(t.appDb, tok, meta, { cache: new ContextCache() }))).toBeInstanceOf(
        UnauthenticatedError,
      );
    });
  });

  describe("createPlatformAdmin + platformLogin", () => {
    it("creates a super admin, the reset link sets a password, platform login works", async () => {
      const email = `  First.Admin-${newId()}@Example.COM `;
      const r = await createPlatformAdmin(t.appDb, { email, name: "First Admin" });
      expect(r.created).toBe(true);
      if (!r.created) return;
      expect(r.link).toMatch(/\/reset-password\?token=/);

      const [u] = await t.migratorDb.select().from(users).where(eq(users.id, r.userId));
      expect(u!.email).toBe(email.trim().toLowerCase());
      expect(u!.passwordHash).toBeNull();
      expect(u!.emailVerifiedAt).not.toBeNull();
      expect(u!.status).toBe("active");
      const [pa] = await t.migratorDb.select().from(platformAdmins).where(eq(platformAdmins.userId, r.userId));
      expect(pa).toMatchObject({ platformRole: "super_admin", isActive: true });

      // before a password is set, login fails generically
      const early = await platformLogin(t.appDb, { email: u!.email, password: PASSWORD, ip: "10.9.1.1", userAgent: "ua" });
      expect(early).toEqual({ ok: false });

      const token = new URL(r.link).searchParams.get("token")!;
      const mailer = createMemoryMailer();
      expect(await resetPassword(t.appDb, token, PASSWORD, { mailer })).toEqual({ ok: true });
      expect(await resetPassword(t.appDb, token, PASSWORD, { mailer })).toEqual({ ok: false }); // single use

      const ok = await platformLogin(t.appDb, { email: u!.email.toUpperCase(), password: PASSWORD, ip: "10.9.1.2", userAgent: "ua" });
      expect(ok.ok).toBe(true);
      if (!ok.ok) return;
      const actor = await resolvePlatformActor(t.appDb, ok.token, meta);
      expect(actor.platformRole).toBe("super_admin");
      expect(actor.userId).toBe(r.userId);
      // the platform token is not a tenant session
      expect(await rejection(loadRequestContext(t.appDb, ok.token, meta, { cache: new ContextCache() }))).toBeInstanceOf(
        UnauthenticatedError,
      );
    });

    it("reissues the link only for an active platform admin without a password", async () => {
      const email = `reissue-${newId()}@example.com`;
      const r = await createPlatformAdmin(t.appDb, { email, name: "Re Issue" });
      if (!r.created) throw new Error("expected created");
      const first = new URL(r.link).searchParams.get("token")!;
      const again = await reissuePlatformAdminLink(t.appDb, email.toUpperCase());
      expect(again.reissued).toBe(true);
      if (!again.reissued) return;
      const mailer = createMemoryMailer();
      expect(await resetPassword(t.appDb, first, PASSWORD, { mailer })).toEqual({ ok: false }); // old link invalidated
      expect(await resetPassword(t.appDb, new URL(again.link).searchParams.get("token")!, PASSWORD, { mailer })).toEqual({ ok: true });
      // now has a password: not eligible
      expect(await reissuePlatformAdminLink(t.appDb, email)).toEqual({ reissued: false });
    });

    it("reissue is not eligible for tenant users, unknown emails or inactive admins", async () => {
      const plain = await mkUser("plain-nopw", { password: false });
      const [pu] = await t.migratorDb.select().from(users).where(eq(users.id, plain));
      expect(await reissuePlatformAdminLink(t.appDb, pu!.email)).toEqual({ reissued: false });
      expect(await reissuePlatformAdminLink(t.appDb, "nobody@nowhere.test")).toEqual({ reissued: false });
      const inactive = await mkUser("inactive-nopw", { password: false });
      await t.migratorDb.insert(platformAdmins).values({ userId: inactive, platformRole: "admin", isActive: false });
      const [iu] = await t.migratorDb.select().from(users).where(eq(users.id, inactive));
      expect(await reissuePlatformAdminLink(t.appDb, iu!.email)).toEqual({ reissued: false });
    });

    it("the app role cannot update or delete platform_admins", async () => {
      const id = await mkPlatformUser("support");
      for (const q of [
        t.appDb.update(platformAdmins).set({ platformRole: "super_admin" }).where(eq(platformAdmins.userId, id)),
        t.appDb.delete(platformAdmins).where(eq(platformAdmins.userId, id)),
      ]) {
        expect(pgCode(await rejection(q))).toBe("42501");
      }
    });

    it("refuses to touch an existing user (same email, any case)", async () => {
      const id = await mkUser("existing");
      const [u] = await t.migratorDb.select().from(users).where(eq(users.id, id));
      const r = await createPlatformAdmin(t.appDb, { email: u!.email.toUpperCase(), name: "Evil" });
      expect(r).toEqual({ created: false });
      const [after] = await t.migratorDb.select().from(users).where(eq(users.id, id));
      expect(after!.name).toBe("existing");
      expect(await t.migratorDb.select().from(platformAdmins).where(eq(platformAdmins.userId, id))).toHaveLength(0);
    });

    it("rejects an invalid email or empty name", async () => {
      expect(await rejection(createPlatformAdmin(t.appDb, { email: "nope", name: "X" }))).toBeInstanceOf(ValidationError);
      expect(await rejection(createPlatformAdmin(t.appDb, { email: "a@b.test", name: "  " }))).toBeInstanceOf(ValidationError);
    });

    it("a tenant user cannot obtain a platform session, indistinguishable from a wrong password", async () => {
      const { ownerUserId } = await prov("Tenant Login Co");
      const [u] = await t.migratorDb.select().from(users).where(eq(users.id, ownerUserId));
      const tenantUserAttempt = await platformLogin(t.appDb, { email: u!.email, password: PASSWORD, ip: "10.9.2.1", userAgent: "ua" });
      const wrongPassword = await platformLogin(t.appDb, { email: u!.email, password: "Wrong-Password-123", ip: "10.9.2.2", userAgent: "ua" });
      const unknown = await platformLogin(t.appDb, { email: "ghost@nowhere.test", password: PASSWORD, ip: "10.9.2.3", userAgent: "ua" });
      expect(tenantUserAttempt).toEqual({ ok: false });
      expect(wrongPassword).toEqual(tenantUserAttempt);
      expect(unknown).toEqual(tenantUserAttempt);
      // the same credentials do work for a normal tenant login
      expect((await login(t.appDb, { email: u!.email, password: PASSWORD, ip: "10.9.2.4", userAgent: "ua" })).ok).toBe(true);
    });

    it("a platform admin's platform login does not yield a tenant session, and inactive admins are refused", async () => {
      const id = await mkPlatformUser("support");
      const [u] = await t.migratorDb.select().from(users).where(eq(users.id, id));
      const ok = await platformLogin(t.appDb, { email: u!.email, password: PASSWORD, ip: "10.9.3.1", userAgent: "ua" });
      expect(ok.ok).toBe(true);
      await t.migratorDb.update(platformAdmins).set({ isActive: false }).where(eq(platformAdmins.userId, id));
      const refused = await platformLogin(t.appDb, { email: u!.email, password: PASSWORD, ip: "10.9.3.2", userAgent: "ua" });
      expect(refused).toEqual({ ok: false });
    });
  });

  describe("setTenantStatus", () => {
    it("support cannot suspend; nothing changes and nothing is audited", async () => {
      const { tenantId, ownerUserId } = await prov("Support Blocked Co");
      const support = await actorFor("support");
      const err = await rejection(setTenantStatus(t.appDb, support, tenantId, "suspended", "because I can"));
      expect(err).toBeInstanceOf(ForbiddenError);
      expect((err as ForbiddenError).code).toBe("PLATFORM_FORBIDDEN");
      const ctx = await loadRequestContext(t.appDb, await session(ownerUserId, "tenant", tenantId), meta, { cache: new ContextCache() });
      expect(ctx.tenantId).toBe(tenantId);
      const rows = await t.migratorDb.select().from(platformAuditLogs).where(eq(platformAuditLogs.entityId, tenantId));
      expect(rows).toHaveLength(0);
    });

    it("admin suspends: the tenant's very next request fails (TENANT_INACTIVE) and a platform audit row is written; reactivate restores", async () => {
      const { tenantId, ownerUserId } = await prov("Suspend Me Co");
      const cache = new ContextCache();
      const token = await session(ownerUserId, "tenant", tenantId);
      await loadRequestContext(t.appDb, token, meta, { cache }); // warm the cache

      const admin = await actorFor("admin");
      await setTenantStatus(t.appDb, admin, tenantId, "suspended", "  Unpaid invoice 42  ");
      const err = await rejection(loadRequestContext(t.appDb, token, meta, { cache }));
      expect(err).toBeInstanceOf(ForbiddenError);
      expect((err as ForbiddenError).code).toBe("TENANT_INACTIVE");

      const rows = await t.migratorDb
        .select()
        .from(platformAuditLogs)
        .where(eq(platformAuditLogs.entityId, tenantId))
        .orderBy(desc(platformAuditLogs.at));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actorUserId: admin.userId,
        action: "tenant.suspended",
        entityType: "tenant",
        entityId: tenantId,
        ip: meta.ip,
      });
      expect(rows[0]!.after).toEqual({ reason: "Unpaid invoice 42", before: "active", after: "suspended" });
      const dump = JSON.stringify(rows[0]);
      expect(dump).not.toMatch(/password|token|@x\.test/i);

      await setTenantStatus(t.appDb, admin, tenantId, "active", "Paid");
      expect((await loadRequestContext(t.appDb, token, meta, { cache })).tenantId).toBe(tenantId);
      const all = await t.migratorDb.select().from(platformAuditLogs).where(eq(platformAuditLogs.entityId, tenantId));
      expect(all.map((r) => r.action).sort()).toEqual(["tenant.reactivated", "tenant.suspended"]);
    });

    it("super_admin may suspend; a no-op is idempotent with no extra audit row", async () => {
      const { tenantId } = await prov("Idempotent Co");
      const sa = await actorFor("super_admin");
      await setTenantStatus(t.appDb, sa, tenantId, "suspended", "first");
      await setTenantStatus(t.appDb, sa, tenantId, "suspended", "second");
      const rows = await t.migratorDb.select().from(platformAuditLogs).where(eq(platformAuditLogs.entityId, tenantId));
      expect(rows).toHaveLength(1);
      await setTenantStatus(t.appDb, sa, tenantId, "active", "undo");
      const noop = await t.migratorDb.select().from(platformAuditLogs).where(eq(platformAuditLogs.entityId, tenantId));
      expect(noop).toHaveLength(2);
      await setTenantStatus(t.appDb, sa, tenantId, "active", "undo again");
      expect(await t.migratorDb.select().from(platformAuditLogs).where(eq(platformAuditLogs.entityId, tenantId))).toHaveLength(2);
    });

    it("rolls the status change back when the audit insert fails (atomic)", async () => {
      const { tenantId } = await prov("Atomic Co");
      const admin = await actorFor("admin");
      await t.migratorDb.execute(sql.raw(`create function pg_temp_fail() returns trigger language plpgsql as $$ begin raise exception 'audit boom'; end $$`));
      await t.migratorDb.execute(sql.raw(`create trigger fail_audit before insert on platform_audit_logs for each row execute function pg_temp_fail()`));
      try {
        await rejection(setTenantStatus(t.appDb, admin, tenantId, "suspended", "should roll back"));
      } finally {
        await t.migratorDb.execute(sql.raw(`drop trigger fail_audit on platform_audit_logs`));
        await t.migratorDb.execute(sql.raw(`drop function pg_temp_fail()`));
      }
      const [row] = await t.migratorDb.select().from(tenants).where(eq(tenants.id, tenantId));
      expect(row!.status).toBe("active");
      expect(await t.migratorDb.select().from(platformAuditLogs).where(eq(platformAuditLogs.entityId, tenantId))).toHaveLength(0);
    });

    it("two concurrent suspends: both succeed, exactly one audit row with an accurate before", async () => {
      const { tenantId } = await prov("Concurrent Co");
      const admin = await actorFor("admin");
      // The first transaction stalls (holding the row lock) after its UPDATE so the second must wait on it.
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const first = changeTenantStatusAudited(
        t.appDb,
        { tenantId, status: "suspended", actorUserId: admin.userId, ip: meta.ip, reason: "first" },
        { afterUpdate: () => gate },
      );
      await new Promise((r) => setTimeout(r, 200));
      const second = setTenantStatus(t.appDb, admin, tenantId, "suspended", "second");
      await new Promise((r) => setTimeout(r, 200));
      release();
      await Promise.all([first, second]);
      const rows = await t.migratorDb.select().from(platformAuditLogs).where(eq(platformAuditLogs.entityId, tenantId));
      expect(rows).toHaveLength(1);
      expect(rows[0]!.after).toEqual({ reason: "first", before: "active", after: "suspended" });
    });

    it("only active<->suspended: closed and pending cannot be changed", async () => {
      const admin = await actorFor("admin");
      for (const [from, to] of [
        ["closed", "active"],
        ["closed", "suspended"],
        ["pending", "active"],
        ["pending", "suspended"],
      ] as const) {
        const { tenantId } = await prov(`Transition ${from} ${to}`);
        await t.migratorDb.update(tenants).set({ status: from }).where(eq(tenants.id, tenantId));
        const err = await rejection(setTenantStatus(t.appDb, admin, tenantId, to, "invalid transition"));
        expect(err).toBeInstanceOf(ConflictError);
        expect((err as ConflictError).code).toBe("INVALID_TENANT_TRANSITION");
        const [row] = await t.migratorDb.select().from(tenants).where(eq(tenants.id, tenantId));
        expect(row!.status).toBe(from);
        expect(await t.migratorDb.select().from(platformAuditLogs).where(eq(platformAuditLogs.entityId, tenantId))).toHaveLength(0);
      }
    });

    it("validates reason, status and tenant", async () => {
      const { tenantId } = await prov("Validation Co");
      const admin = await actorFor("admin");
      for (const reason of ["", "  ab  ", "x".repeat(501)]) {
        expect(await rejection(setTenantStatus(t.appDb, admin, tenantId, "suspended", reason))).toBeInstanceOf(ValidationError);
      }
      expect(
        await rejection(setTenantStatus(t.appDb, admin, tenantId, "closed" as unknown as "active", "closing it")),
      ).toBeInstanceOf(ValidationError);
      expect(await rejection(setTenantStatus(t.appDb, admin, newId(), "suspended", "no such tenant"))).toBeInstanceOf(NotFoundError);
      expect(await rejection(setTenantStatus(t.appDb, admin, "not-a-uuid", "suspended", "bad id"))).toBeInstanceOf(NotFoundError);
      // a forged actor role is not trusted over a malformed one
      const forged = { ...admin, platformRole: "root" } as unknown as PlatformActor;
      expect(await rejection(setTenantStatus(t.appDb, forged, tenantId, "suspended", "forged"))).toBeInstanceOf(ForbiddenError);
      expect(await t.migratorDb.select().from(platformAuditLogs).where(eq(platformAuditLogs.entityId, tenantId))).toHaveLength(0);
    });
  });

  describe("listTenants", () => {
    it("rows are metadata only: exact keys, no member names or emails", async () => {
      const { tenantId } = await prov("Keys Co");
      await addMembers(tenantId, 1);
      const actor = await actorFor("support"); // any platform role may list
      const { rows } = await listTenants(t.appDb, actor, { page: 1, pageSize: 100 });
      const row = rows.find((r) => r.id === tenantId)!;
      expect(Object.keys(row).sort()).toEqual(["createdAt", "id", "memberCount", "name", "planCode", "slug", "status"]);
      const dump = JSON.stringify(rows);
      expect(dump).not.toMatch(/@x\.test|owner|emp-/);
      expect(row.createdAt).toBeInstanceOf(Date);
      expect(row.planCode).toBe("starter");
      expect(row.status).toBe("active");
    });

    it("counts only active memberships, per tenant", async () => {
      const a = await prov("Count A");
      const b = await prov("Count B");
      await addMembers(a.tenantId, 2); // + owner = 3 active
      await addMembers(a.tenantId, 4, "disabled");
      await addMembers(b.tenantId, 1); // + owner = 2
      const actor = await actorFor("admin");
      const { rows } = await listTenants(t.appDb, actor, { page: 1, pageSize: 100 });
      expect(rows.find((r) => r.id === a.tenantId)!.memberCount).toBe(3);
      expect(rows.find((r) => r.id === b.tenantId)!.memberCount).toBe(2);
    });

    it("paginates, clamps page and pageSize, and orders newest first with a stable tiebreak", async () => {
      for (let i = 0; i < 5; i++) await prov(`Page Co ${i}`);
      const actor = await actorFor("support");
      const all = await listTenants(t.appDb, actor, { page: 1, pageSize: 100 });
      expect(all.total).toBe(all.rows.length);
      expect(all.total).toBeGreaterThanOrEqual(5);
      const times = all.rows.map((r) => r.createdAt.getTime());
      expect(times).toEqual([...times].sort((x, y) => y - x));

      const p1 = await listTenants(t.appDb, actor, { page: 1, pageSize: 2 });
      const p2 = await listTenants(t.appDb, actor, { page: 2, pageSize: 2 });
      expect(p1.rows.map((r) => r.id)).toEqual(all.rows.slice(0, 2).map((r) => r.id));
      expect(p2.rows.map((r) => r.id)).toEqual(all.rows.slice(2, 4).map((r) => r.id));
      expect(p1.total).toBe(all.total);

      const clampedSize = await listTenants(t.appDb, actor, { page: 1, pageSize: 100_000 });
      expect(clampedSize.rows.length).toBeLessThanOrEqual(100);
      const clampedPage = await listTenants(t.appDb, actor, { page: -3, pageSize: 2 });
      expect(clampedPage.rows.map((r) => r.id)).toEqual(p1.rows.map((r) => r.id));
      const zeroSize = await listTenants(t.appDb, actor, { page: 1, pageSize: 0 });
      expect(zeroSize.rows.length).toBe(1);
      const nan = await listTenants(t.appDb, actor, { page: Number.NaN, pageSize: Number.NaN });
      expect(nan.rows.length).toBeGreaterThan(0);
      const huge = await listTenants(t.appDb, actor, { page: Number.MAX_SAFE_INTEGER, pageSize: 100 });
      expect(huge.rows).toEqual([]);
      const beyond = await listTenants(t.appDb, actor, { page: 9999, pageSize: 2 });
      expect(beyond.rows).toEqual([]);
      expect(beyond.total).toBe(all.total);
    });

    it("rejects a forged actor", async () => {
      const forged = { userId: newId(), platformRole: "tenant_owner", ip: "1", requestId: "r" } as unknown as PlatformActor;
      expect(await rejection(listTenants(t.appDb, forged, { page: 1, pageSize: 10 }))).toBeInstanceOf(ForbiddenError);
    });
  });
});
