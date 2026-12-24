import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { desc, eq, sql } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { auditLogs, outboxEvents, platformAuditLogs } from "@/modules/core/db/schema";
import { recordAudit, recordPlatformAudit } from "@/modules/core/audit/audit";
import { publishEvent } from "@/modules/core/audit/outbox";
import { withTenant } from "@/modules/core/tenancy/withTenant";
import { createTestDatabase, pgCode, rejection, type TestDatabase } from "./helpers/db";
import { seedTwoTenants, type TwoTenants } from "./helpers/tenants";

const INSUFFICIENT_PRIVILEGE = "42501";

describe("audit log and outbox", () => {
  let t: TestDatabase;
  let fx: TwoTenants;

  const ctxFor = (who: TwoTenants["a"], over: Record<string, unknown> = {}) => ({
    tenantId: who.tenantId,
    userId: who.userId,
    ip: "10.1.2.3",
    requestId: "req-1",
    actingAsSupport: false,
    ...over,
  });

  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 1 });
    fx = await seedTwoTenants(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("an audit row written in a rolled-back transaction disappears", async () => {
    const entityId = newId();
    const err = await rejection(
      withTenant(
        fx.a.tenantId,
        async (tx) => {
          await recordAudit(tx, ctxFor(fx.a), { action: "x.rollback", entityType: "x", entityId });
          throw new Error("boom");
        },
        t.appDb,
      ),
    );
    expect((err as Error).message).toBe("boom");
    const rows = await withTenant(
      fx.a.tenantId,
      (tx) => tx.select().from(auditLogs).where(eq(auditLogs.entityId, entityId)),
      t.appDb,
    );
    expect(rows).toEqual([]);
  });

  it("stores before/after as JSON and persists request context fields", async () => {
    const entityId = newId();
    await withTenant(
      fx.a.tenantId,
      (tx) =>
        recordAudit(tx, ctxFor(fx.a, { actingAsSupport: true }), {
          action: "role.update",
          entityType: "role",
          entityId,
          before: { name: "Old", perms: ["a"] },
          after: { name: "New", perms: ["a", "b"] },
        }),
      t.appDb,
    );
    const [row] = await withTenant(
      fx.a.tenantId,
      (tx) => tx.select().from(auditLogs).where(eq(auditLogs.entityId, entityId)),
      t.appDb,
    );
    expect(row?.before).toEqual({ name: "Old", perms: ["a"] });
    expect(row?.after).toEqual({ name: "New", perms: ["a", "b"] });
    expect(row?.tenantId).toBe(fx.a.tenantId);
    expect(row?.actorUserId).toBe(fx.a.userId);
    expect(row?.ip).toBe("10.1.2.3");
    expect(row?.requestId).toBe("req-1");
    expect(row?.actingAsSupport).toBe(true);
    expect(row?.action).toBe("role.update");
    expect(row?.entityType).toBe("role");
  });

  it("redacts secrets in before and after before storage", async () => {
    const entityId = newId();
    await withTenant(
      fx.a.tenantId,
      (tx) =>
        recordAudit(tx, ctxFor(fx.a), {
          action: "user.update",
          entityType: "user",
          entityId,
          before: { email: "a@x.test", password: "old" },
          after: { email: "b@x.test", nested: { token: "t" } },
        }),
      t.appDb,
    );
    const [row] = await withTenant(
      fx.a.tenantId,
      (tx) => tx.select().from(auditLogs).where(eq(auditLogs.entityId, entityId)),
      t.appDb,
    );
    expect(row?.before).toEqual({ email: "a@x.test", password: "[redacted]" });
    expect(row?.after).toEqual({ email: "b@x.test", nested: { token: "[redacted]" } });
  });

  it("tenant A's audit row is invisible inside withTenant(B) and vice versa", async () => {
    const idA = newId();
    const idB = newId();
    await withTenant(fx.a.tenantId, (tx) => recordAudit(tx, ctxFor(fx.a), { action: "iso", entityType: "iso", entityId: idA }), t.appDb);
    await withTenant(fx.b.tenantId, (tx) => recordAudit(tx, ctxFor(fx.b), { action: "iso", entityType: "iso", entityId: idB }), t.appDb);
    const seenByB = await withTenant(fx.b.tenantId, (tx) => tx.select().from(auditLogs).where(eq(auditLogs.action, "iso")), t.appDb);
    const seenByA = await withTenant(fx.a.tenantId, (tx) => tx.select().from(auditLogs).where(eq(auditLogs.action, "iso")), t.appDb);
    expect(seenByB.map((r) => r.entityId)).toEqual([idB]);
    expect(seenByA.map((r) => r.entityId)).toEqual([idA]);
  });

  it("recordAudit with another tenant's id inside withTenant(A) is rejected by RLS", async () => {
    const err = await rejection(
      withTenant(fx.a.tenantId, (tx) => recordAudit(tx, ctxFor(fx.b), { action: "evil", entityType: "x" }), t.appDb),
    );
    expect(pgCode(err)).toBe(INSUFFICIENT_PRIVILEGE);
  });

  it("the app role cannot UPDATE or DELETE an audit row", async () => {
    const entityId = newId();
    await withTenant(fx.a.tenantId, (tx) => recordAudit(tx, ctxFor(fx.a), { action: "ro", entityType: "ro", entityId }), t.appDb);
    const upd = await rejection(
      withTenant(fx.a.tenantId, (tx) => tx.update(auditLogs).set({ action: "tampered" }).where(eq(auditLogs.entityId, entityId)), t.appDb),
    );
    expect(pgCode(upd)).toBe(INSUFFICIENT_PRIVILEGE);
    const del = await rejection(
      withTenant(fx.a.tenantId, (tx) => tx.delete(auditLogs).where(eq(auditLogs.entityId, entityId)), t.appDb),
    );
    expect(pgCode(del)).toBe(INSUFFICIENT_PRIVILEGE);
    const rows = await withTenant(
      fx.a.tenantId,
      (tx) => tx.select().from(auditLogs).where(eq(auditLogs.entityId, entityId)),
      t.appDb,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.action).toBe("ro");
  });

  it("round-trips __proto__ keys and Map keys through jsonb without leaking secrets", async () => {
    const entityId = newId();
    const after = JSON.parse('{"__proto__":{"a":1,"password":"leak-1"},"password":"leak-2","keep":"yes"}');
    after.m = new Map([["token", "leak-3"], ["fine", "ok"]]);
    after.n = { m2: new Map<unknown, unknown>([[{ k: 1 }, "v"], ["Secret", "leak-4"]]) };
    await withTenant(fx.a.tenantId, (tx) => recordAudit(tx, ctxFor(fx.a), { action: "proto", entityType: "p", entityId, after }), t.appDb);
    const raw = await withTenant(fx.a.tenantId, (tx) => tx.execute(sql`select after::text as txt, after->'__proto__' as proto from audit_logs where entity_id = ${entityId}`), t.appDb);
    const row = raw.rows[0] as { txt: string; proto: unknown };
    expect(row.txt).not.toMatch(/leak-/);
    expect(row.proto).toEqual({ a: 1, password: "[redacted]" });
    const [r] = await withTenant(fx.a.tenantId, (tx) => tx.select().from(auditLogs).where(eq(auditLogs.entityId, entityId)), t.appDb);
    const a = r?.after as Record<string, unknown>;
    expect(a.keep).toBe("yes");
    expect(a.password).toBe("[redacted]");
    expect(a.m).toEqual({ token: "[redacted]", fine: "ok" });
  });

  it("before/after undefined and null are stored as SQL NULL", async () => {
    const e1 = newId();
    const e2 = newId();
    await withTenant(fx.a.tenantId, async (tx) => {
      await recordAudit(tx, ctxFor(fx.a), { action: "nul", entityType: "n", entityId: e1 });
      await recordAudit(tx, ctxFor(fx.a), { action: "nul", entityType: "n", entityId: e2, before: null, after: null });
    }, t.appDb);
    const rows = await withTenant(fx.a.tenantId, (tx) => tx.select().from(auditLogs).where(eq(auditLogs.action, "nul")), t.appDb);
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.before).toBeNull();
      expect(r.after).toBeNull();
    }
    const raw = await withTenant(fx.a.tenantId, (tx) => tx.execute(sql`select count(*)::int as n from audit_logs where action = 'nul' and before is null and after is null`), t.appDb);
    expect((raw.rows[0] as { n: number }).n).toBe(2);
  });

  it("platform audit rows are written with no tenant context, redacted, and are immutable", async () => {
    const entityId = newId();
    await recordPlatformAudit(t.appDb, {
      actorUserId: fx.a.userId,
      action: "tenant.suspend",
      entityType: "tenant",
      entityId,
      after: { status: "suspended", token: "t" },
      ip: "203.0.113.9",
    });
    const [row] = await t.appDb.select().from(platformAuditLogs).where(eq(platformAuditLogs.entityId, entityId));
    expect(row?.action).toBe("tenant.suspend");
    expect(row?.actorUserId).toBe(fx.a.userId);
    expect(row?.ip).toBe("203.0.113.9");
    expect(row?.after).toEqual({ status: "suspended", token: "[redacted]" });
    const upd = await rejection(t.appDb.update(platformAuditLogs).set({ action: "x" }).where(eq(platformAuditLogs.entityId, entityId)));
    expect(pgCode(upd)).toBe(INSUFFICIENT_PRIVILEGE);
    const del = await rejection(t.appDb.delete(platformAuditLogs).where(eq(platformAuditLogs.entityId, entityId)));
    expect(pgCode(del)).toBe(INSUFFICIENT_PRIVILEGE);
  });

  it("outbox events are written in the same transaction (rollback removes them)", async () => {
    const marker = newId();
    await rejection(
      withTenant(
        fx.a.tenantId,
        async (tx) => {
          await publishEvent(tx, fx.a.tenantId, "test.rolled_back", { marker });
          throw new Error("boom");
        },
        t.appDb,
      ),
    );
    await withTenant(fx.a.tenantId, (tx) => publishEvent(tx, fx.a.tenantId, "test.committed", { marker }), t.appDb);
    const rows = await withTenant(fx.a.tenantId, (tx) => tx.select().from(outboxEvents).orderBy(desc(outboxEvents.createdAt)), t.appDb);
    const mine = rows.filter((r) => (r.payload as { marker?: string }).marker === marker);
    expect(mine.map((r) => r.type)).toEqual(["test.committed"]);
    expect(mine[0]?.tenantId).toBe(fx.a.tenantId);
    expect(mine[0]?.processedAt).toBeNull();
  });

  it("outbox events are invisible across tenants and cross-tenant publish is rejected", async () => {
    await withTenant(fx.a.tenantId, (tx) => publishEvent(tx, fx.a.tenantId, "iso.event", { n: 1 }), t.appDb);
    const seenByB = await withTenant(fx.b.tenantId, (tx) => tx.select().from(outboxEvents).where(eq(outboxEvents.type, "iso.event")), t.appDb);
    expect(seenByB).toEqual([]);
    const err = await rejection(
      withTenant(fx.a.tenantId, (tx) => publishEvent(tx, fx.b.tenantId, "evil", {}), t.appDb),
    );
    expect(pgCode(err)).toBe(INSUFFICIENT_PRIVILEGE);
  });

  it("outbox payloads are stored as given (not redacted)", async () => {
    await withTenant(fx.a.tenantId, (tx) => publishEvent(tx, fx.a.tenantId, "raw.event", { a: [1, { b: 2 }] }), t.appDb);
    const [row] = await withTenant(fx.a.tenantId, (tx) => tx.select().from(outboxEvents).where(eq(outboxEvents.type, "raw.event")), t.appDb);
    expect(row?.payload).toEqual({ a: [1, { b: 2 }] });
  });
});
