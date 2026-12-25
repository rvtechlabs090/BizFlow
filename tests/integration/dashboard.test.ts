import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ForbiddenError } from "@/lib/errors";
import {
  getDashboardSummary,
  getShellInfo,
  listMyWorkspaces,
} from "@/modules/core/tenancy/dashboardService";
import { getSessionInfo } from "@/modules/core/auth/sessionInfo";
import { createSession, revokeSession } from "@/modules/core/auth/session";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import type { RequestContext } from "@/modules/core/tenancy/context";
import { createTestDatabase, rejection, type TestDatabase } from "./helpers/db";
import { recordAudit } from "@/modules/core/audit/audit";
import { withTenant } from "@/modules/core/tenancy/withTenant";
import { platformAdmins } from "@/modules/core/db/schema";
import { ctxFor, ctxWithPermissions, mkUser, provisionWithOwner } from "./helpers/ctx";

describe("dashboard summary and shell info", () => {
  let t: TestDatabase;
  let a: Awaited<ReturnType<typeof provisionWithOwner>>;
  let b: Awaited<ReturnType<typeof provisionWithOwner>>;
  let ctxA: RequestContext;

  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 4 });
    await seedCatalogs(t.migratorDb);
    a = await provisionWithOwner(t, "Acme Traders", "starter");
    // B is on a larger plan (more modules) and has its own audit history.
    b = await provisionWithOwner(t, "Beta Stores", "business");
    ctxA = await ctxFor(t, a.ownerUserId, a.tenantId);
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("returns real counts, modules, plan, trial and recent audit for the tenant", async () => {
    const s = await getDashboardSummary(ctxA, t.appDb);
    expect(s.memberCount).toBe(1);
    expect(s.enabledModules.map((m) => m.code)).toContain("core");
    expect(s.plan).toMatchObject({ code: "starter" });
    expect(s.subscription?.status).toBe("trial");
    expect(s.subscription?.trialEndsAt).toBeInstanceOf(Date);
    expect(s.recentAudit).not.toBeNull();
    expect(s.recentAudit!.length).toBeGreaterThan(0);
    expect(s.recentAudit!.length).toBeLessThanOrEqual(10);
    for (const e of s.recentAudit!) {
      expect(Object.keys(e).sort()).toEqual(["action", "actorName", "at"]);
    }
  });

  it("does not leak another tenant's data", async () => {
    const ctxB = await ctxFor(t, b.ownerUserId, b.tenantId);
    await withTenant(
      b.tenantId,
      async (tx) => {
        for (let i = 0; i < 3; i++) {
          await recordAudit(tx, ctxB, { action: `betaonly.secret_${i}`, entityType: "test" });
        }
      },
      t.appDb,
    );
    const sA = await getDashboardSummary(ctxA, t.appDb);
    const sB = await getDashboardSummary(ctxB, t.appDb);

    // B's audit rows are visible to B and never to A.
    expect(sB.recentAudit!.some((e) => e.action.startsWith("betaonly."))).toBe(true);
    expect(sA.recentAudit!.some((e) => e.action.startsWith("betaonly."))).toBe(false);

    // Different module sets / plans stay separate.
    expect(sA.enabledModules.map((m) => m.code).sort()).toEqual(["attendance", "core", "hrm"]);
    expect(sB.enabledModules.map((m) => m.code)).toEqual(expect.arrayContaining(["payroll", "reports"]));
    expect(sA.plan).toMatchObject({ code: "starter" });
    expect(sB.plan).toMatchObject({ code: "business" });
    expect(sA.memberCount).toBe(1);
    expect(sB.memberCount).toBe(1);

    const shellA = await getShellInfo(ctxA, t.appDb);
    expect(shellA.tenantName).toBe("Acme Traders");
    expect((await getShellInfo(ctxB, t.appDb)).tenantName).toBe("Beta Stores");
  });

  it("requires core.dashboard.read", async () => {
    const c = await provisionWithOwner(t, "Perm Co", "starter");
    const noPerm = await ctxWithPermissions(t, c.tenantId, ["core.user.read"]);
    const err = await rejection(getDashboardSummary(noPerm, t.appDb));
    expect(err).toBeInstanceOf(ForbiddenError);
  });

  it("hides recent audit from users without core.audit.read and counts members", async () => {
    const c = await provisionWithOwner(t, "Count Co", "starter");
    const dashOnly = await ctxWithPermissions(t, c.tenantId, ["core.dashboard.read"]);
    await ctxWithPermissions(t, c.tenantId, ["core.user.read"]);
    const s = await getDashboardSummary(dashOnly, t.appDb);
    expect(s.recentAudit).toBeNull();
    expect(s.memberCount).toBe(3); // owner + the two members created in this test
  });

  it("honours the scope of core.audit.read: all tenant-wide, own only the caller's rows, other scopes omitted", async () => {
    const c = await provisionWithOwner(t, "Scope Co", "starter");
    const ctxC = await ctxFor(t, c.ownerUserId, c.tenantId);
    const other = await mkUser(t, "Other Actor");
    await withTenant(
      c.tenantId,
      async (tx) => {
        await recordAudit(tx, { ...ctxC, userId: other }, { action: "scope.other_actor", entityType: "test" });
        await recordAudit(tx, ctxC, { action: "scope.my_action", entityType: "test" });
      },
      t.appDb,
    );
    const withScope = (scope: "all" | "own" | "department" | "branch"): RequestContext => ({
      ...ctxC,
      permissions: new Map([
        ["core.dashboard.read", "all"],
        ["core.audit.read", scope],
      ]),
    });
    const all = await getDashboardSummary(withScope("all"), t.appDb);
    expect(all.recentAudit!.some((e) => e.action === "scope.other_actor")).toBe(true);
    const own = await getDashboardSummary(withScope("own"), t.appDb);
    expect(own.recentAudit!.length).toBeGreaterThan(0);
    expect(own.recentAudit!.some((e) => e.action === "scope.my_action")).toBe(true);
    expect(own.recentAudit!.some((e) => e.action === "scope.other_actor")).toBe(false);
    expect((await getDashboardSummary(withScope("department"), t.appDb)).recentAudit).toBeNull();
    expect((await getDashboardSummary(withScope("branch"), t.appDb)).recentAudit).toBeNull();
  });

  it("masks platform-admin actors as BizOS Support", async () => {
    const c = await provisionWithOwner(t, "Mask Co", "starter");
    const ctxC = await ctxFor(t, c.ownerUserId, c.tenantId);
    const adminId = await mkUser(t, "Hidden Admin Name");
    await t.migratorDb.insert(platformAdmins).values({ userId: adminId, platformRole: "support" });
    await withTenant(
      c.tenantId,
      (tx) => recordAudit(tx, { ...ctxC, userId: adminId }, { action: "support.touch", entityType: "test" }),
      t.appDb,
    );
    const s = await getDashboardSummary(ctxC, t.appDb);
    const touch = s.recentAudit!.find((e) => e.action === "support.touch");
    expect(touch?.actorName).toBe("BizOS Support");
    expect(JSON.stringify(s.recentAudit)).not.toContain("Hidden Admin Name");
  });

  it("limits recent audit to the last 10 entries", async () => {
    await withTenant(
      a.tenantId,
      async (tx) => {
        for (let i = 0; i < 15; i++) {
          await recordAudit(tx, ctxA, { action: `test.bulk_${i}`, entityType: "test" });
        }
      },
      t.appDb,
    );
    const s = await getDashboardSummary(ctxA, t.appDb);
    expect(s.recentAudit).toHaveLength(10);
    expect(s.recentAudit![0]!.action).toMatch(/^test\.bulk_/);
    expect(s.recentAudit![0]!.actorName).toBeTruthy();
  });

  it("lists workspaces and resolves session info", async () => {
    const ws = await listMyWorkspaces(ctxA, t.appDb);
    expect(ws).toEqual([{ tenantId: a.tenantId, tenantName: "Acme Traders", active: true }]);
    const { token } = await createSession(t.appDb, {
      userId: a.ownerUserId,
      tenantId: null,
      kind: "tenant",
      ip: "1.1.1.1",
      userAgent: "ua",
    });
    const info = await getSessionInfo(t.appDb, token);
    expect(info?.userId).toBe(a.ownerUserId);
    expect(info?.activeTenantId).toBeNull();
    expect(info?.workspaces.map((w) => w.tenantId)).toEqual([a.tenantId]);
    expect(await getSessionInfo(t.appDb, "bogus")).toBeNull();
    expect(await getSessionInfo(t.appDb, undefined)).toBeNull();
  });

  it("a presented previous session can be revoked via its session info (login hygiene)", async () => {
    const { token } = await createSession(t.appDb, {
      userId: a.ownerUserId,
      tenantId: a.tenantId,
      kind: "tenant",
      ip: "1.1.1.1",
      userAgent: "ua",
    });
    const info = await getSessionInfo(t.appDb, token);
    expect(info).not.toBeNull();
    await revokeSession(t.appDb, info!.sessionId);
    expect(await getSessionInfo(t.appDb, token)).toBeNull();
  });
});
