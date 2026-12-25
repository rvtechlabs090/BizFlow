import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/errors";
import {
  auditLogs,
  plans,
  tenantModules,
  tenants,
} from "@/modules/core/db/schema";
import { loadRequestContext } from "@/modules/core/tenancy/loadContext";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import type { RequestContext } from "@/modules/core/tenancy/context";
import { createSession } from "@/modules/core/auth/session";
import * as svc from "@/modules/core/settings";
import {
  asTenant,
  createTestDatabase,
  rejection,
  type TestDatabase,
} from "./helpers/db";
import { ctxFor, ctxWithPermissions, provisionWithOwner } from "./helpers/ctx";

const meta = { ip: "10.0.0.7", requestId: "req-s" };

// The services default to the process app DB; bind them to the per-file test database.
let testDb: TestDatabase;
const getTenantProfile = (c: RequestContext) =>
  svc.getTenantProfile(c, testDb.appDb);
const updateTenantProfile = (c: RequestContext, i: unknown) =>
  svc.updateTenantProfile(c, i, testDb.appDb);
const listModules = (c: RequestContext) => svc.listModules(c, testDb.appDb);
const setModuleEnabled = (c: RequestContext, code: string, on: boolean) =>
  svc.setModuleEnabled(c, code, on, testDb.appDb);
const listBranches = (c: RequestContext) => svc.listBranches(c, testDb.appDb);
const createBranch = (c: RequestContext, i: unknown) =>
  svc.createBranch(c, i, testDb.appDb);
const updateBranch = (c: RequestContext, id: string, i: unknown) =>
  svc.updateBranch(c, id, i, testDb.appDb);

describe("tenant settings, modules and branches", () => {
  let t: TestDatabase;
  let a: Awaited<ReturnType<typeof provisionWithOwner>>;
  let b: Awaited<ReturnType<typeof provisionWithOwner>>;
  let ctxA: RequestContext;
  let ctxB: RequestContext;

  const audits = (tenantId: string, action: string) =>
    asTenant(t.migratorDb, tenantId, (tx) =>
      tx.select().from(auditLogs).where(eq(auditLogs.action, action)),
    );
  const enabledNow = async (ctx: RequestContext) => {
    const { token } = await createSession(t.appDb, {
      userId: ctx.userId,
      tenantId: ctx.tenantId,
      kind: "tenant",
      ip: meta.ip,
      userAgent: "ua",
    });
    // default (process-wide) cache: proves setModuleEnabled invalidates it
    return (await loadRequestContext(t.appDb, token, meta)).enabledModules;
  };

  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 8 });
    testDb = t;
    await seedCatalogs(t.migratorDb);
    // business plan: core,hrm,attendance,payroll,reports; 5 branches
    a = await provisionWithOwner(t, "Acme Traders", "business");
    b = await provisionWithOwner(t, "Beta Stores", "business");
    ctxA = await ctxFor(t, a.ownerUserId, a.tenantId);
    ctxB = await ctxFor(t, b.ownerUserId, b.tenantId);
  });
  afterAll(async () => {
    await t?.drop();
  });

  describe("tenant profile", () => {
    it("returns the profile and tenant basics", async () => {
      const p = await getTenantProfile(ctxA);
      expect(p).toMatchObject({
        name: "Acme Traders",
        legalName: "Acme Traders",
        country: "LK",
        currency: "LKR",
        timezone: "Asia/Colombo",
        fiscalYearStart: 4,
      });
    });

    it("updates partially, bumps updated_at, audits before/after", async () => {
      const before = await getTenantProfile(ctxA);
      await new Promise((r) => setTimeout(r, 15));
      const after = await updateTenantProfile(ctxA, {
        name: "Acme Trading",
        phone: "+94 11 234 5678",
        timezone: "Asia/Kolkata",
        currency: "USD",
        fiscalYearStart: 1,
      });
      expect(after).toMatchObject({
        name: "Acme Trading",
        phone: "+94 11 234 5678",
        timezone: "Asia/Kolkata",
        currency: "USD",
        legalName: "Acme Traders",
      });
      expect(after.updatedAt.getTime()).toBeGreaterThan(
        before.updatedAt.getTime(),
      );
      const [tenantRow] = await t.migratorDb
        .select()
        .from(tenants)
        .where(eq(tenants.id, a.tenantId));
      expect(tenantRow!.name).toBe("Acme Trading");
      const rows = await audits(a.tenantId, "tenant.profile_updated");
      expect(rows).toHaveLength(1);
      expect(rows[0]!.before).toMatchObject({
        name: "Acme Traders",
        currency: "LKR",
      });
      expect(rows[0]!.after).toMatchObject({
        name: "Acme Trading",
        currency: "USD",
      });
      expect(rows[0]!.actorUserId).toBe(a.ownerUserId);
    });

    it("does not touch another tenant's profile", async () => {
      expect((await getTenantProfile(ctxB)).name).toBe("Beta Stores");
    });

    it.each([
      ["bad timezone", { timezone: "Mars/Olympus" }, "timezone"],
      ["bad currency", { currency: "usd" }, "currency"],
      ["bad currency length", { currency: "LKRR" }, "currency"],
      ["bad country", { country: "Sri Lanka" }, "country"],
      ["short name", { name: "A" }, "name"],
      ["bad phone", { phone: "call me" }, "phone"],
      ["bad fiscal start", { fiscalYearStart: 13 }, "fiscalYearStart"],
      ["unknown key", { tenantId: "x" }, "tenantId"],
      ["unknown key 2", { status: "closed" }, "status"],
    ])("rejects %s", async (_n, patch, field) => {
      const err = await rejection(updateTenantProfile(ctxA, patch as never));
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).fieldErrors).toHaveProperty(field);
    });

    it("rejects an empty patch", async () => {
      expect(await rejection(updateTenantProfile(ctxA, {}))).toBeInstanceOf(
        ValidationError,
      );
    });

    it("invalid updates write nothing and no audit", async () => {
      const n = (await audits(a.tenantId, "tenant.profile_updated")).length;
      await rejection(
        updateTenantProfile(ctxA, { name: "Fine Name", timezone: "Nope" }),
      );
      expect((await getTenantProfile(ctxA)).name).toBe("Acme Trading");
      expect((await audits(a.tenantId, "tenant.profile_updated")).length).toBe(
        n,
      );
    });
  });

  describe("modules", () => {
    it("lists the catalog with plan availability, dependencies and canEnable", async () => {
      const list = await listModules(ctxA);
      const by = Object.fromEntries(list.map((m) => [m.code, m]));
      expect(list.map((m) => m.code).sort()).toEqual([
        "attendance",
        "core",
        "crm",
        "hrm",
        "payroll",
        "reports",
        "self_service",
      ]);
      expect(by.core).toMatchObject({
        enabled: true,
        availableInPlan: true,
        canEnable: false,
      });
      expect(by.hrm).toMatchObject({
        enabled: true,
        availableInPlan: true,
        dependsOn: ["core"],
      });
      expect(by.crm).toMatchObject({
        enabled: false,
        availableInPlan: false,
        canEnable: false,
      });
      expect(by.crm!.reason).toBeTruthy();
    });

    it("refuses unknown, plan-excluded and core-disable", async () => {
      expect(
        await rejection(setModuleEnabled(ctxA, "nope", true)),
      ).toBeInstanceOf(NotFoundError);
      const e1 = await rejection(setModuleEnabled(ctxA, "crm", true));
      expect(e1).toBeInstanceOf(ConflictError);
      expect((e1 as ConflictError).code).toBe("MODULE_NOT_IN_PLAN");
      const e2 = await rejection(setModuleEnabled(ctxA, "core", false));
      expect((e2 as ConflictError).code).toBe("MODULE_CORE_REQUIRED");
    });

    it("refuses disabling a module another enabled module depends on", async () => {
      const e = await rejection(setModuleEnabled(ctxA, "hrm", false));
      expect(e).toBeInstanceOf(ConflictError);
      expect((e as ConflictError).code).toBe("MODULE_REQUIRED_BY_OTHER");
    });

    it("toggles modules, audits, refreshes the context cache, and is idempotent", async () => {
      expect((await enabledNow(ctxA)).has("attendance")).toBe(true);
      await setModuleEnabled(ctxA, "attendance", false);
      expect((await enabledNow(ctxA)).has("attendance")).toBe(false);
      expect(await audits(a.tenantId, "module.disabled")).toHaveLength(1);

      // idempotent disable: no extra audit
      await setModuleEnabled(ctxA, "attendance", false);
      expect(await audits(a.tenantId, "module.disabled")).toHaveLength(1);

      await setModuleEnabled(ctxA, "attendance", true);
      expect((await enabledNow(ctxA)).has("attendance")).toBe(true);
      const en = await audits(a.tenantId, "module.enabled");
      expect(en).toHaveLength(1);
      await setModuleEnabled(ctxA, "attendance", true);
      expect(await audits(a.tenantId, "module.enabled")).toHaveLength(1);
    });

    it("refuses enabling a module whose dependency is disabled", async () => {
      // tenant B: turn off attendance, payroll (never on?), then hrm; then payroll cannot be enabled
      await setModuleEnabled(ctxB, "attendance", false);
      await setModuleEnabled(ctxB, "payroll", false);
      await setModuleEnabled(ctxB, "self_service", false).catch(
        () => undefined,
      );
      await setModuleEnabled(ctxB, "hrm", false);
      const e = await rejection(setModuleEnabled(ctxB, "payroll", true));
      expect((e as ConflictError).code).toBe("MODULE_DEPENDENCY_DISABLED");
      const e2 = await rejection(setModuleEnabled(ctxB, "attendance", true));
      expect((e2 as ConflictError).code).toBe("MODULE_DEPENDENCY_DISABLED");
      // restore
      await setModuleEnabled(ctxB, "hrm", true);
      await setModuleEnabled(ctxB, "attendance", true);
      await setModuleEnabled(ctxB, "payroll", true);
    });

    it("module changes on one tenant never affect another", async () => {
      const rows = await asTenant(t.migratorDb, b.tenantId, (tx) =>
        tx
          .select()
          .from(tenantModules)
          .where(and(eq(tenantModules.moduleCode, "attendance"))),
      );
      expect(rows.every((r) => r.tenantId === b.tenantId)).toBe(true);
    });

    it("serializes concurrent toggles (payroll on vs hrm off) into a consistent state", async () => {
      const c = await provisionWithOwner(t, "Concurrent Co", "business");
      const ctxC = await ctxFor(t, c.ownerUserId, c.tenantId);
      await setModuleEnabled(ctxC, "attendance", false);
      for (let round = 0; round < 5; round++) {
        await setModuleEnabled(ctxC, "payroll", false);
        await setModuleEnabled(ctxC, "hrm", true);
        const results = await Promise.allSettled([
          setModuleEnabled(ctxC, "payroll", true),
          setModuleEnabled(ctxC, "hrm", false),
        ]);
        const ok = results.filter((r) => r.status === "fulfilled").length;
        expect(ok).toBe(1);
        const failure = results.find(
          (r) => r.status === "rejected",
        ) as PromiseRejectedResult;
        expect(failure.reason).toBeInstanceOf(ConflictError);
        expect([
          "MODULE_DEPENDENCY_DISABLED",
          "MODULE_REQUIRED_BY_OTHER",
        ]).toContain((failure.reason as ConflictError).code);
        const state = new Map(
          (await listModules(ctxC)).map((m) => [m.code, m.enabled]),
        );
        if (state.get("payroll")) expect(state.get("hrm")).toBe(true);
      }
    });
  });

  describe("branches", () => {
    it("lists the provisioned head office", async () => {
      const list = await listBranches(ctxA);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        name: "Head Office",
        isHeadOffice: true,
      });
    });

    it("creates, updates and audits; name unique case-insensitively", async () => {
      const br = await createBranch(ctxA, {
        name: "  Kandy  ",
        address: "12 Temple Rd",
      });
      expect(br).toMatchObject({
        name: "Kandy",
        address: "12 Temple Rd",
        isHeadOffice: false,
      });
      expect(await audits(a.tenantId, "branch.created")).toHaveLength(1);

      const dup = await rejection(createBranch(ctxA, { name: "kandy" }));
      expect(dup).toBeInstanceOf(ConflictError);
      expect((dup as ConflictError).code).toBe("BRANCH_NAME_TAKEN");

      const upd = await updateBranch(ctxA, br.id, {
        name: "Kandy City",
        address: null,
      });
      expect(upd).toMatchObject({ name: "Kandy City", address: null });
      const ev = await audits(a.tenantId, "branch.updated");
      expect(ev).toHaveLength(1);
      expect(ev[0]!.before).toMatchObject({ name: "Kandy" });
      expect(ev[0]!.after).toMatchObject({ name: "Kandy City" });

      // renaming to own name in a different case is fine; to another branch's name is not
      await updateBranch(ctxA, br.id, { name: "KANDY CITY" });
      const dup2 = await rejection(
        updateBranch(ctxA, br.id, { name: "head office" }),
      );
      expect((dup2 as ConflictError).code).toBe("BRANCH_NAME_TAKEN");
    });

    it("rejects invalid input and unknown keys", async () => {
      expect(await rejection(createBranch(ctxA, { name: "x" }))).toBeInstanceOf(
        ValidationError,
      );
      expect(
        await rejection(
          createBranch(ctxA, { name: "Galle", tenantId: "z" } as never),
        ),
      ).toBeInstanceOf(ValidationError);
      const list = await listBranches(ctxA);
      expect(
        await rejection(updateBranch(ctxA, list[0]!.id, {})),
      ).toBeInstanceOf(ValidationError);
    });

    it("keeps at most one head office (new head office unsets the previous)", async () => {
      const galle = await createBranch(ctxA, {
        name: "Galle",
        isHeadOffice: true,
      });
      expect(galle.isHeadOffice).toBe(true);
      let heads = (await listBranches(ctxA)).filter((x) => x.isHeadOffice);
      expect(heads.map((h) => h.name)).toEqual(["Galle"]);
      const old = (await listBranches(ctxA)).find(
        (x) => x.name === "Head Office",
      )!;
      await updateBranch(ctxA, old.id, { isHeadOffice: true });
      heads = (await listBranches(ctxA)).filter((x) => x.isHeadOffice);
      expect(heads.map((h) => h.name)).toEqual(["Head Office"]);
    });

    it("enforces the plan max_branches (null = unlimited)", async () => {
      // business plan = 5; A already has Head Office, Kandy City, Galle = 3
      await createBranch(ctxA, { name: "Jaffna" });
      await createBranch(ctxA, { name: "Matara" });
      const e = await rejection(createBranch(ctxA, { name: "Badulla" }));
      expect(e).toBeInstanceOf(ConflictError);
      expect((e as ConflictError).code).toBe("PLAN_LIMIT");

      await t.migratorDb
        .update(plans)
        .set({ maxBranches: null })
        .where(eq(plans.code, "business"));
      try {
        await createBranch(ctxA, { name: "Badulla" });
      } finally {
        await t.migratorDb
          .update(plans)
          .set({ maxBranches: 5 })
          .where(eq(plans.code, "business"));
      }
      expect((await listBranches(ctxA)).length).toBe(6);
    });

    it("concurrent creates cannot exceed the limit or duplicate a name", async () => {
      const d = await provisionWithOwner(t, "Race Co", "business");
      const ctxD = await ctxFor(t, d.ownerUserId, d.tenantId);
      const r = await Promise.allSettled(
        Array.from({ length: 8 }, (_, i) =>
          createBranch(ctxD, { name: `Br ${i}` }),
        ),
      );
      expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(4); // 1 head + 4 = 5
      const dupes = await Promise.allSettled([
        updateBranch(ctxD, (await listBranches(ctxD))[0]!.id, { name: "Same" }),
        updateBranch(ctxD, (await listBranches(ctxD))[1]!.id, { name: "same" }),
      ]);
      expect(dupes.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    });

    it("tenant A cannot read or edit tenant B's branch; lists never leak", async () => {
      const bList = await listBranches(ctxB);
      const bBranch = bList[0]!;
      expect(bList.every((x) => x.id !== undefined)).toBe(true);
      expect(
        await rejection(updateBranch(ctxA, bBranch.id, { name: "Hijacked" })),
      ).toBeInstanceOf(NotFoundError);
      expect((await listBranches(ctxB))[0]!.name).toBe(bBranch.name);
      const aIds = (await listBranches(ctxA)).map((x) => x.id);
      expect(aIds).not.toContain(bBranch.id);
      expect(
        await rejection(
          updateBranch(ctxA, "00000000-0000-7000-8000-000000000000", {
            name: "Nope Nope",
          }),
        ),
      ).toBeInstanceOf(NotFoundError);
    });
  });

  describe("permissions", () => {
    it("every function denies a member without the permission", async () => {
      const nobody = await ctxWithPermissions(t, a.tenantId, [
        "core.dashboard.read",
      ]);
      const noDash = await ctxWithPermissions(t, a.tenantId, [
        "core.audit.read",
      ]);
      const denied = async (p: Promise<unknown>) => {
        const e = await rejection(p);
        expect(e).toBeInstanceOf(ForbiddenError);
        expect((e as ForbiddenError).code).toBe("PERMISSION_DENIED");
      };
      await denied(getTenantProfile(nobody));
      await denied(updateTenantProfile(nobody, { name: "Hacked" }));
      await denied(listModules(nobody));
      await denied(setModuleEnabled(nobody, "attendance", false));
      await denied(listBranches(noDash));
      await denied(createBranch(nobody, { name: "Denied Branch" }));
      const id = (await listBranches(ctxA))[0]!.id;
      await denied(updateBranch(nobody, id, { name: "Denied Name" }));
      expect((await getTenantProfile(ctxA)).name).not.toBe("Hacked");
    });

    it("read permissions suffice for reads and manage permissions for writes", async () => {
      const reader = await ctxWithPermissions(t, a.tenantId, [
        "core.tenant.read",
        "core.dashboard.read",
      ]);
      expect((await getTenantProfile(reader)).name).toBeTruthy();
      expect((await listBranches(reader)).length).toBeGreaterThan(0);
      const mod = await ctxWithPermissions(t, a.tenantId, [
        "core.module.manage",
      ]);
      expect((await listModules(mod)).length).toBe(7);
      const mgr = await ctxWithPermissions(t, a.tenantId, [
        "core.tenant.manage",
      ]);
      await updateTenantProfile(mgr, { phone: "+94 77 123 4567" });
    });
  });
});
