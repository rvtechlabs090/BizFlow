import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ForbiddenError } from "@/lib/errors";
import {
  getDashboardSummary,
  getShellInfo,
  listMyWorkspaces,
} from "@/modules/core/tenancy/dashboardService";
import { getSessionInfo } from "@/modules/core/auth/sessionInfo";
import { createSession } from "@/modules/core/auth/session";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import type { RequestContext } from "@/modules/core/tenancy/context";
import { createTestDatabase, rejection, type TestDatabase } from "./helpers/db";
import { ctxFor, ctxWithPermissions, provisionWithOwner } from "./helpers/ctx";

describe("dashboard summary and shell info", () => {
  let t: TestDatabase;
  let a: Awaited<ReturnType<typeof provisionWithOwner>>;
  let b: Awaited<ReturnType<typeof provisionWithOwner>>;
  let ctxA: RequestContext;

  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 4 });
    await seedCatalogs(t.migratorDb);
    a = await provisionWithOwner(t, "Acme Traders", "starter");
    b = await provisionWithOwner(t, "Beta Stores", "starter");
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
    const sA = await getDashboardSummary(ctxA, t.appDb);
    const sB = await getDashboardSummary(ctxB, t.appDb);
    expect(sA.memberCount).toBe(1);
    expect(sB.memberCount).toBe(1);
    const shellA = await getShellInfo(ctxA, t.appDb);
    expect(shellA.tenantName).toBe("Acme Traders");
  });

  it("requires core.dashboard.read", async () => {
    const noPerm = await ctxWithPermissions(t, a.tenantId, ["core.user.read"]);
    const err = await rejection(getDashboardSummary(noPerm, t.appDb));
    expect(err).toBeInstanceOf(ForbiddenError);
  });

  it("hides recent audit from users without core.audit.read", async () => {
    const dashOnly = await ctxWithPermissions(t, a.tenantId, ["core.dashboard.read"]);
    const s = await getDashboardSummary(dashOnly, t.appDb);
    expect(s.recentAudit).toBeNull();
    expect(s.memberCount).toBe(3); // owner + two custom-role members added above
  });

  it("limits recent audit to the last 10 entries", async () => {
    const { recordAudit } = await import("@/modules/core/audit/audit");
    const { withTenant } = await import("@/modules/core/tenancy/withTenant");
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
});
