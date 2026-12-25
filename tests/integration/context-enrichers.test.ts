import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  clearContextEnrichers,
  registerContextEnricher,
  type ContextEnricher,
} from "@/modules/core/tenancy/contextEnrichers";
import { ContextCache, invalidateMembershipCache } from "@/modules/core/tenancy/contextCache";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import { createSession } from "@/modules/core/auth/session";
import { loadRequestContext } from "@/modules/core/tenancy/loadContext";
import { createTestDatabase, rejection, type TestDatabase } from "./helpers/db";
import { ctxFor, provisionWithOwner } from "./helpers/ctx";

const fake = (name: string, d: string[], b: string[], calls?: { n: number }): ContextEnricher => ({
  name,
  async load() {
    if (calls) calls.n++;
    return { departmentIds: d, branchIds: b };
  },
});

describe("context enrichers", () => {
  let t: TestDatabase;
  let tenantId: string;
  let ownerUserId: string;
  let membershipId: string;

  beforeAll(async () => {
    t = await createTestDatabase();
    await seedCatalogs(t.migratorDb);
    const p = await provisionWithOwner(t, "Enrich Co");
    tenantId = p.tenantId;
    ownerUserId = p.ownerUserId;
    membershipId = (await ctxFor(t, ownerUserId, tenantId)).membershipId;
  });
  afterEach(() => clearContextEnrichers());
  afterAll(async () => {
    await t?.drop();
  });

  it("carries enricher output into the context", async () => {
    const ctx = await ctxFor(t, ownerUserId, tenantId, new ContextCache(), [fake("a", ["d1"], ["b1"])]);
    expect(ctx.departmentIds).toEqual(["d1"]);
    expect(ctx.branchIds).toEqual(["b1"]);
  });

  it("defaults to empty arrays with no enrichers", async () => {
    const ctx = await ctxFor(t, ownerUserId, tenantId);
    expect(ctx.departmentIds).toEqual([]);
    expect(ctx.branchIds).toEqual([]);
  });

  it("unions and de-duplicates several enrichers", async () => {
    const ctx = await ctxFor(t, ownerUserId, tenantId, new ContextCache(), [
      fake("a", ["d1", "d2"], ["b1"]),
      fake("b", ["d2", "d3"], ["b1", "b2"]),
    ]);
    expect([...ctx.departmentIds!].sort()).toEqual(["d1", "d2", "d3"]);
    expect([...ctx.branchIds!].sort()).toEqual(["b1", "b2"]);
  });

  it("caches the enrichment until the membership cache is invalidated", async () => {
    const cache = new ContextCache();
    const calls = { n: 0 };
    const enrichers = [fake("a", ["d1"], [], calls)];
    await ctxFor(t, ownerUserId, tenantId, cache, enrichers);
    await ctxFor(t, ownerUserId, tenantId, cache, enrichers);
    expect(calls.n).toBe(1);
    invalidateMembershipCache(membershipId, cache);
    await ctxFor(t, ownerUserId, tenantId, cache, enrichers);
    expect(calls.n).toBe(2);
  });

  it("fails closed when an enricher throws", async () => {
    const bad: ContextEnricher = {
      name: "bad",
      async load() {
        throw new Error("boom");
      },
    };
    const { token } = await createSession(t.appDb, {
      userId: ownerUserId,
      tenantId,
      kind: "tenant",
      ip: "10.0.0.7",
      userAgent: "ua",
    });
    const err = await rejection(
      loadRequestContext(t.appDb, token, { ip: "10.0.0.7", requestId: "r" }, { cache: new ContextCache(), enrichers: [bad] }),
    );
    expect((err as Error).message).toBe("boom");
  });

  it("a throwing enricher does not poison the cache", async () => {
    const cache = new ContextCache();
    let fail = true;
    const flaky: ContextEnricher = {
      name: "flaky",
      async load() {
        if (fail) throw new Error("boom");
        return { departmentIds: ["d9"] };
      },
    };
    await expect(ctxFor(t, ownerUserId, tenantId, cache, [flaky])).rejects.toThrow("boom");
    fail = false;
    expect((await ctxFor(t, ownerUserId, tenantId, cache, [flaky])).departmentIds).toEqual(["d9"]);
  });

  it("mutating a returned context does not change the cached bundle", async () => {
    const cache = new ContextCache();
    const e = [fake("a", ["d1"], ["b1"])];
    const first = await ctxFor(t, ownerUserId, tenantId, cache, e);
    (first.departmentIds as string[]).push("evil");
    (first.branchIds as string[]).length = 0;
    const second = await ctxFor(t, ownerUserId, tenantId, cache, e);
    expect(second.departmentIds).toEqual(["d1"]);
    expect(second.branchIds).toEqual(["b1"]);
  });

  it("registered enrichers are used by default and re-registering a name replaces it", async () => {
    registerContextEnricher(fake("reg", ["old"], []));
    registerContextEnricher(fake("reg", ["new"], []));
    const ctx = await ctxFor(t, ownerUserId, tenantId);
    expect(ctx.departmentIds).toEqual(["new"]);
  });
});
