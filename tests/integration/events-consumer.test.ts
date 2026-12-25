import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createDb } from "@/modules/core/db/client";
import { branches, outboxEvents } from "@/modules/core/db/schema";
import { publishEvent } from "@/modules/core/audit/outbox";
import { withTenant } from "@/modules/core/tenancy/withTenant";
import { clearEventHandlers, registerEventHandler } from "@/modules/core/events/registry";
import { MAX_ATTEMPTS, processOutboxBatch } from "@/modules/core/events/consumer";
import { createTestDatabase, type TestDatabase } from "./helpers/db";
import { seedTwoTenants, type TwoTenants } from "./helpers/tenants";

describe("outbox consumer", () => {
  let t: TestDatabase;
  let fx: TwoTenants;
  let extra: ReturnType<typeof createDb>;

  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 8 });
    fx = await seedTwoTenants(t.migratorDb);
    extra = createDb(t.appUrl, 4, "extra");
  });
  afterEach(async () => {
    clearEventHandlers();
    for (const who of [fx.a, fx.b]) {
      await withTenant(who.tenantId, (tx) => tx.delete(outboxEvents), t.appDb);
    }
  });
  afterAll(async () => {
    await extra?.$client.end();
    await t?.drop();
  });

  const publish = (tenantId: string, type: string, payload: unknown = {}) =>
    withTenant(tenantId, (tx) => publishEvent(tx, tenantId, type, payload), t.appDb);
  const row = async (tenantId: string, type: string) => {
    const rows = await withTenant(
      tenantId,
      (tx) => tx.select().from(outboxEvents).where(eq(outboxEvents.type, type)).orderBy(outboxEvents.createdAt, outboxEvents.id),
      t.appDb,
    );
    return rows;
  };
  const run = (tenantIds = [fx.a.tenantId, fx.b.tenantId]) => processOutboxBatch({ db: t.appDb, tenantIds });

  it("runs the handler in the event's tenant context (other tenants' rows are invisible)", async () => {
    await publish(fx.a.tenantId, "Ctx", { n: 1 });
    const seen: { branches: string[]; tenantId: string; payload: unknown }[] = [];
    registerEventHandler("Ctx", "h", async (tx, ev) => {
      const bs = await tx.select({ id: branches.id }).from(branches);
      seen.push({ branches: bs.map((b) => b.id), tenantId: ev.tenantId, payload: ev.payload });
    });
    const r = await run();
    expect(r).toMatchObject({ processed: 1, failed: 0, poisoned: 0 });
    expect(seen).toEqual([{ branches: [fx.a.branchId], tenantId: fx.a.tenantId, payload: { n: 1 } }]);
    const [e] = await row(fx.a.tenantId, "Ctx");
    expect(e?.processedAt).not.toBeNull();
  });

  it("a failing handler does not block later events; its writes roll back and attempts is bumped", async () => {
    await publish(fx.a.tenantId, "Two", { k: "first" });
    await publish(fx.a.tenantId, "Two", { k: "second" });
    const done: string[] = [];
    registerEventHandler("Two", "h", async (tx, ev) => {
      const k = (ev.payload as { k: string }).k;
      await tx.insert(branches).values({ tenantId: ev.tenantId, name: `side-${k}` });
      if (k === "first") throw new Error("boom");
      done.push(k);
    });
    const r = await run();
    expect(r).toMatchObject({ processed: 1, failed: 1, poisoned: 0 });
    const rows = await row(fx.a.tenantId, "Two");
    expect(rows.map((x) => [x.processedAt !== null, x.attempts])).toEqual([[false, 1], [true, 0]]);
    expect(done).toEqual(["second"]);
    const names = await withTenant(fx.a.tenantId, (tx) => tx.select({ n: branches.name }).from(branches), t.appDb);
    expect(names.map((x) => x.n)).toContain("side-second");
    expect(names.map((x) => x.n)).not.toContain("side-first");
    await withTenant(fx.a.tenantId, (tx) => tx.delete(branches).where(sql`name like 'side-%'`), t.appDb);
  });

  it("a poison event stops after MAX_ATTEMPTS and is counted as poisoned", async () => {
    await publish(fx.a.tenantId, "Poison");
    let calls = 0;
    registerEventHandler("Poison", "h", async () => {
      calls++;
      throw new Error("always");
    });
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      expect(await run()).toMatchObject({ failed: 1, poisoned: 0 });
    }
    expect(await run()).toMatchObject({ failed: 1, poisoned: 1 });
    expect(calls).toBe(MAX_ATTEMPTS);
    expect(await run()).toMatchObject({ processed: 0, failed: 0, poisoned: 1 });
    expect(calls).toBe(MAX_ATTEMPTS);
    const [e] = await row(fx.a.tenantId, "Poison");
    expect(e).toMatchObject({ attempts: MAX_ATTEMPTS, processedAt: null });
  });

  it("two concurrent consumers (separate connections) process each event exactly once", async () => {
    for (let i = 0; i < 12; i++) await publish(fx.a.tenantId, "Conc", { i });
    const count = new Map<string, number>();
    registerEventHandler("Conc", "h", async (_tx, ev) => {
      count.set(ev.id, (count.get(ev.id) ?? 0) + 1);
      await new Promise((r) => setTimeout(r, 40));
    });
    const [r1, r2] = await Promise.all([
      processOutboxBatch({ db: t.appDb, tenantIds: [fx.a.tenantId], limitPerTenant: 6 }),
      processOutboxBatch({ db: extra, tenantIds: [fx.a.tenantId], limitPerTenant: 6 }),
    ]);
    expect(r1.processed + r2.processed).toBe(12);
    expect(count.size).toBe(12);
    expect([...count.values()].every((n) => n === 1)).toBe(true);
  });

  it("leaves events with no handler untouched until a handler is registered", async () => {
    await publish(fx.a.tenantId, "Later");
    expect(await run()).toMatchObject({ processed: 0, failed: 0, poisoned: 0, skippedUnhandled: 1 });
    let [e] = await row(fx.a.tenantId, "Later");
    expect(e).toMatchObject({ processedAt: null, attempts: 0 });
    let calls = 0;
    registerEventHandler("Later", "h", async () => {
      calls++;
    });
    expect(await run()).toMatchObject({ processed: 1, skippedUnhandled: 0 });
    [e] = await row(fx.a.tenantId, "Later");
    expect(e?.processedAt).not.toBeNull();
    expect(calls).toBe(1);
  });

  it("a failure outside the savepoint (bad tenant) is counted and does not stop other tenants", async () => {
    await publish(fx.a.tenantId, "Next");
    registerEventHandler("Next", "h", async () => {});
    const r = await processOutboxBatch({ db: t.appDb, tenantIds: ["not-a-uuid", fx.a.tenantId] });
    expect(r).toMatchObject({ tenants: 2, processed: 1, failed: 1 });
  });

  it("never logs the error message (pg messages can embed personal data)", async () => {
    await publish(fx.a.tenantId, "Leak");
    registerEventHandler("Leak", "h", async () => {
      throw new Error("duplicate key value (nic)=(199012345678)");
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await run();
      const out = spy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(out).toContain("outbox handler failed");
      expect(out).toContain('"handler":"h"');
      expect(out).not.toContain("199012345678");
    } finally {
      spy.mockRestore();
    }
  });

  it("redelivery (processed_at reset) runs the handlers again: at-least-once", async () => {
    await publish(fx.a.tenantId, "Redo");
    let calls = 0;
    registerEventHandler("Redo", "h", async () => {
      calls++;
    });
    await run();
    await withTenant(fx.a.tenantId, (tx) => tx.update(outboxEvents).set({ processedAt: null }).where(eq(outboxEvents.type, "Redo")), t.appDb);
    await run();
    expect(calls).toBe(2);
  });

  it("never runs tenant A's event in tenant B's context; events are per tenant", async () => {
    await publish(fx.a.tenantId, "Iso");
    await publish(fx.b.tenantId, "Iso");
    const seen: string[] = [];
    registerEventHandler("Iso", "h", async (tx, ev) => {
      const bs = await tx.select({ t: branches.tenantId }).from(branches);
      expect(bs.every((b) => b.t === ev.tenantId)).toBe(true);
      seen.push(ev.tenantId);
    });
    expect(await run()).toMatchObject({ tenants: 2, processed: 2 });
    expect(seen.sort()).toEqual([fx.a.tenantId, fx.b.tenantId].sort());
  });

  it("without tenantIds it iterates the active tenants", async () => {
    await publish(fx.a.tenantId, "Auto");
    registerEventHandler("Auto", "h", async () => {});
    const r = await processOutboxBatch({ db: t.appDb });
    expect(r.tenants).toBeGreaterThanOrEqual(2);
    expect(r.processed).toBe(1);
  });
});
