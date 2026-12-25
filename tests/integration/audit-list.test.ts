import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ForbiddenError } from "@/lib/errors";
import { listAuditLogs } from "@/modules/core/audit/auditService";
import { recordAudit } from "@/modules/core/audit/audit";
import { withTenant } from "@/modules/core/tenancy/withTenant";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import type { RequestContext } from "@/modules/core/tenancy/context";
import { createTestDatabase, rejection, type TestDatabase } from "./helpers/db";
import { platformAdmins } from "@/modules/core/db/schema";
import { ctxFor, ctxWithPermissions, mkUser, provisionWithOwner } from "./helpers/ctx";

describe("listAuditLogs", () => {
  let t: TestDatabase;
  let a: Awaited<ReturnType<typeof provisionWithOwner>>;
  let b: Awaited<ReturnType<typeof provisionWithOwner>>;
  let ctxA: RequestContext;
  let ctxB: RequestContext;

  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 4 });
    await seedCatalogs(t.migratorDb);
    a = await provisionWithOwner(t, "Acme Traders", "starter");
    b = await provisionWithOwner(t, "Beta Stores", "starter");
    ctxA = await ctxFor(t, a.ownerUserId, a.tenantId);
    ctxB = await ctxFor(t, b.ownerUserId, b.tenantId);
    await withTenant(
      a.tenantId,
      async (tx) => {
        for (let i = 0; i < 12; i++) {
          await recordAudit(tx, ctxA, {
            action: "test.event",
            entityType: "thing",
            entityId: `t${i}`,
            before: { n: i, password: "hunter2" },
            after: { n: i + 1, token: "abc", note: "100%_literal" },
          });
        }
        await recordAudit(tx, ctxA, { action: "other.thing", entityType: "thing" });
      },
      t.appDb,
    );
    await withTenant(
      b.tenantId,
      (tx) => recordAudit(tx, ctxB, { action: "test.event", entityType: "thing", entityId: "b-only" }),
      t.appDb,
    );
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("paginates newest first with safe fields only", async () => {
    const p1 = await listAuditLogs(ctxA, { page: 1, pageSize: 5, action: "test.event" }, t.appDb);
    expect(p1.total).toBe(12);
    expect(p1.rows).toHaveLength(5);
    expect(Object.keys(p1.rows[0]!).sort()).toEqual(
      ["action", "actorName", "after", "at", "before", "entityId", "entityType", "id"].sort(),
    );
    const p3 = await listAuditLogs(ctxA, { page: 3, pageSize: 5, action: "test.event" }, t.appDb);
    expect(p3.rows).toHaveLength(2);
    const ids = new Set([...p1.rows, ...p3.rows].map((r) => r.id));
    expect(ids.size).toBe(7);
    expect(p1.rows[0]!.actorName).toBeTruthy();
  });

  it("redacts secrets and returns JSON text", async () => {
    const r = await listAuditLogs(ctxA, { page: 1, pageSize: 1, action: "test.event" }, t.appDb);
    const row = r.rows[0]!;
    expect(row.before).toContain("[redacted]");
    expect(row.before).not.toContain("hunter2");
    expect(row.after).not.toContain('"abc"');
    expect(() => JSON.parse(row.after!)).not.toThrow();
  });

  it("clamps pageSize to 100 and page to >= 1", async () => {
    const r = await listAuditLogs(ctxA, { page: -4, pageSize: 100000 }, t.appDb);
    expect(r.rows.length).toBeLessThanOrEqual(100);
    const none = await listAuditLogs(ctxA, { page: 1, pageSize: Number.NaN }, t.appDb);
    expect(none.rows.length).toBeLessThanOrEqual(25);
  });

  it("filters by action (wildcards literal) and date range", async () => {
    expect((await listAuditLogs(ctxA, { page: 1, pageSize: 50, action: "other" }, t.appDb)).total).toBe(1);
    expect((await listAuditLogs(ctxA, { page: 1, pageSize: 50, action: "%" }, t.appDb)).total).toBe(0);
    const future = new Date(Date.now() + 86_400_000);
    expect((await listAuditLogs(ctxA, { page: 1, pageSize: 50, from: future }, t.appDb)).total).toBe(0);
    expect((await listAuditLogs(ctxA, { page: 1, pageSize: 50, to: future }, t.appDb)).total).toBeGreaterThan(12);
    expect(
      (await listAuditLogs(ctxA, { page: 1, pageSize: 50, to: new Date(Date.now() - 86_400_000) }, t.appDb)).total,
    ).toBe(0);
  });

  it("does not leak another tenant's entries", async () => {
    const r = await listAuditLogs(ctxA, { page: 1, pageSize: 100, action: "test.event" }, t.appDb);
    expect(r.rows.some((x) => x.entityId === "b-only")).toBe(false);
    const rb = await listAuditLogs(ctxB, { page: 1, pageSize: 100, action: "test.event" }, t.appDb);
    expect(rb.rows.map((x) => x.entityId)).toEqual(["b-only"]);
  });

  it("requires core.audit.read", async () => {
    const noPerm = await ctxWithPermissions(t, a.tenantId, ["core.user.read"]);
    expect(await rejection(listAuditLogs(noPerm, { page: 1, pageSize: 10 }, t.appDb))).toBeInstanceOf(ForbiddenError);
  });

  it("limits a non-all scope to the caller's own entries", async () => {
    const reader = await ctxWithPermissions(t, a.tenantId, ["core.audit.read"]);
    const own = new Map(reader.permissions);
    own.set("core.audit.read", "own");
    const narrowed: RequestContext = { ...reader, permissions: own };
    expect((await listAuditLogs(narrowed, { page: 1, pageSize: 50 }, t.appDb)).total).toBe(0);
    expect((await listAuditLogs(reader, { page: 1, pageSize: 50 }, t.appDb)).total).toBeGreaterThan(0);
  });

  it("masks platform-admin actors as BizOS Support", async () => {
    const adminId = await mkUser(t, "Secret Support Person");
    await t.migratorDb.insert(platformAdmins).values({ userId: adminId, platformRole: "support" });
    await withTenant(
      a.tenantId,
      (tx) => recordAudit(tx, { ...ctxA, userId: adminId }, { action: "support.touch", entityType: "thing" }),
      t.appDb,
    );
    const r = await listAuditLogs(ctxA, { page: 1, pageSize: 10, action: "support.touch" }, t.appDb);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]!.actorName).toBe("BizOS Support");
    expect(JSON.stringify(r)).not.toContain("Secret Support Person");
  });
});
