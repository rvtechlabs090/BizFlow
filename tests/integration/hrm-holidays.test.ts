import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { auditLogs } from "@/modules/core/db/schema";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import type { RequestContext } from "@/modules/core/tenancy/context";
import { holidays, hrmSettings } from "@/modules/hrm/db/schema";
import * as hol from "@/modules/hrm/service/holidays";
import { workingDaysFor } from "@/modules/hrm/service/workingDays";
import { withTenant } from "@/modules/core";
import { asTenant, createTestDatabase, pgConstraint, rejection, type TestDatabase } from "./helpers/db";
import { ctxFor, ctxWithPermissions, provisionWithOwner } from "./helpers/ctx";

let t: TestDatabase;
const list = (c: RequestContext, y: number) => hol.listHolidays(c, y, t.appDb);
const create = (c: RequestContext, i: unknown) => hol.createHoliday(c, i, t.appDb);
const update = (c: RequestContext, id: string, i: unknown) => hol.updateHoliday(c, id, i, t.appDb);
const remove = (c: RequestContext, id: string) => hol.deleteHoliday(c, id, t.appDb);
const seed = (c: RequestContext, y: number) => hol.seedHolidayTemplate(c, y, t.appDb);

describe("hrm holidays", () => {
  let a: Awaited<ReturnType<typeof provisionWithOwner>>;
  let b: Awaited<ReturnType<typeof provisionWithOwner>>;
  let ctxA: RequestContext;
  let ctxB: RequestContext;

  const audits = (tenantId: string, action: string, entityId: string) =>
    asTenant(t.migratorDb, tenantId, (tx) =>
      tx.select().from(auditLogs).where(and(eq(auditLogs.action, action), eq(auditLogs.entityId, entityId))),
    );

  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 8 });
    await seedCatalogs(t.migratorDb);
    a = await provisionWithOwner(t, "Acme", "starter");
    b = await provisionWithOwner(t, "Beta", "starter");
    ctxA = await ctxFor(t, a.ownerUserId, a.tenantId);
    ctxB = await ctxFor(t, b.ownerUserId, b.tenantId);
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("creates, lists ordered by date, updates and deletes with audit rows", async () => {
    const late = await create(ctxA, { date: "2031-12-20", name: "Year End", type: "company" });
    const early = await create(ctxA, { date: "2031-03-01", name: "Founders Day", type: "company" });
    expect((await list(ctxA, 2031)).map((h) => h.date)).toEqual(["2031-03-01", "2031-12-20"]);
    expect(await list(ctxA, 2032)).toEqual([]);
    const up = await update(ctxA, early.id, { name: "Founders' Day", type: "public" });
    expect(up).toMatchObject({ name: "Founders' Day", type: "public", date: "2031-03-01" });
    await remove(ctxA, late.id);
    expect((await list(ctxA, 2031)).map((h) => h.id)).toEqual([early.id]);
    expect(await audits(a.tenantId, "holiday.created", early.id)).toHaveLength(1);
    expect(await audits(a.tenantId, "holiday.updated", early.id)).toHaveLength(1);
    expect(await audits(a.tenantId, "holiday.deleted", late.id)).toHaveLength(1);
  });

  it("refuses duplicates by date and name, case-insensitively", async () => {
    const h = await create(ctxA, { date: "2032-05-01", name: "Labour Day", type: "public" });
    expect(await rejection(create(ctxA, { date: "2032-05-01", name: "LABOUR DAY", type: "public" }))).toMatchObject({ code: "HOLIDAY_EXISTS" });
    const other = await create(ctxA, { date: "2032-05-02", name: "Labour Day", type: "public" });
    expect(await rejection(update(ctxA, other.id, { date: "2032-05-01" }))).toMatchObject({ code: "HOLIDAY_EXISTS" });
    await update(ctxA, h.id, { name: "labour day" }); // itself is not a duplicate
  });

  it("rejects invalid input", async () => {
    expect(await rejection(create(ctxA, { date: "2026-02-30", name: "X", type: "public" }))).toBeInstanceOf(ValidationError);
    expect(await rejection(create(ctxA, { date: "2026-02-03", name: "", type: "public" }))).toBeInstanceOf(ValidationError);
    expect(await rejection(create(ctxA, { date: "2026-02-03", name: "X", type: "weird" }))).toBeInstanceOf(ValidationError);
    expect(await rejection(create(ctxA, { date: "2026-02-03", name: "X", type: "public", extra: 1 }))).toBeInstanceOf(ValidationError);
    expect(await rejection(list(ctxA, 1999))).toBeInstanceOf(ValidationError);
  });

  it("seeds only the fixed-date template, idempotently", async () => {
    expect(await seed(ctxA, 2033)).toEqual({ created: 3 });
    expect(await seed(ctxA, 2033)).toEqual({ created: 0 });
    const rows = await list(ctxA, 2033);
    expect(rows.map((r) => [r.date, r.name, r.type])).toEqual([
      ["2033-02-04", "Independence Day", "public"],
      ["2033-05-01", "May Day", "public"],
      ["2033-12-25", "Christmas Day", "public"],
    ]);
    await remove(ctxA, rows[1]!.id);
    expect(await seed(ctxA, 2033)).toEqual({ created: 1 });
  });

  it("lets readers list but only managers write", async () => {
    const reader = await ctxWithPermissions(t, a.tenantId, ["hrm.holiday.read"]);
    const manager = await ctxWithPermissions(t, a.tenantId, ["hrm.holiday.manage"]);
    const h = await create(ctxA, { date: "2034-01-02", name: "Perm Test", type: "company" });
    expect((await list(reader, 2034)).map((x) => x.id)).toContain(h.id);
    for (const p of [
      create(reader, { date: "2034-01-03", name: "N", type: "public" }),
      update(reader, h.id, { name: "N" }),
      remove(reader, h.id),
      seed(reader, 2034),
      list(manager, 2034),
    ]) {
      expect(await rejection(p)).toBeInstanceOf(ForbiddenError);
    }
  });

  it("isolates tenants and treats malformed or foreign ids as not found", async () => {
    const h = await create(ctxA, { date: "2035-01-02", name: "Isolated", type: "company" });
    expect(await list(ctxB, 2035)).toEqual([]);
    expect(await rejection(update(ctxB, h.id, { name: "Hijack" }))).toBeInstanceOf(NotFoundError);
    expect(await rejection(remove(ctxB, h.id))).toBeInstanceOf(NotFoundError);
    expect(await rejection(remove(ctxA, "not-a-uuid"))).toBeInstanceOf(NotFoundError);
    expect(await rejection(update(ctxA, newId(), { name: "Ghost" }))).toBeInstanceOf(NotFoundError);
    expect(await list(ctxA, 2035)).toHaveLength(1);
  });

  it("workingDaysFor uses holidays and the tenant's weekly-off days", async () => {
    await create(ctxA, { date: "2036-06-11", name: "Midweek", type: "public" }); // Wed
    await create(ctxA, { date: "2036-06-14", name: "Saturday Holiday", type: "public" }); // Sat
    const wd = (c: RequestContext, from: string, to: string, half = false) =>
      withTenant(c.tenantId, (tx) => workingDaysFor(tx, c.tenantId, from, to, half), t.appDb);
    // Mon 2036-06-09 .. Sun 2036-06-15: default Sat/Sun off, Wed holiday -> 4.
    expect(await wd(ctxA, "2036-06-09", "2036-06-15")).toBe(4);
    expect(await wd(ctxA, "2036-06-11", "2036-06-11", true)).toBe(0);
    expect(await wd(ctxA, "2036-06-10", "2036-06-10", true)).toBe(0.5);
    // Tenant B has no holidays: 5.
    expect(await wd(ctxB, "2036-06-09", "2036-06-15")).toBe(5);
    // Mon-Sat week for tenant A: Saturday holiday still excluded, so 4 + 0.
    await asTenant(t.migratorDb, a.tenantId, (tx) =>
      tx.insert(hrmSettings).values({ tenantId: a.tenantId, weeklyOffDays: [7] }),
    );
    expect(await wd(ctxA, "2036-06-09", "2036-06-15")).toBe(4);
    expect(await wd(ctxA, "2036-06-16", "2036-06-21")).toBe(6);
    // Tenant B unaffected by A's settings.
    expect(await wd(ctxB, "2036-06-16", "2036-06-21")).toBe(5);
  });

  it("stores every type, and the database CHECK refuses an unknown one", async () => {
    for (const [i, type] of (["public", "mercantile", "poya", "company"] as const).entries()) {
      await create(ctxA, { date: `2037-01-0${i + 1}`, name: `Type ${type}`, type });
    }
    expect((await list(ctxA, 2037)).map((h) => h.type).sort()).toEqual(["company", "mercantile", "poya", "public"]);
    const err = await rejection(
      asTenant(t.migratorDb, a.tenantId, (tx) =>
        tx.insert(holidays).values({ tenantId: a.tenantId, holidayDate: "2037-02-01", name: "Bad", type: "bogus" as never }),
      ),
    );
    expect(pgConstraint(err)).toBe("holidays_type_check");
  });

  it("rejects a no-op update without an audit row", async () => {
    const h = await create(ctxA, { date: "2038-01-02", name: "Noop", type: "company" });
    expect(await rejection(update(ctxA, h.id, { name: undefined }))).toBeInstanceOf(ValidationError);
    expect(await audits(a.tenantId, "holiday.updated", h.id)).toHaveLength(0);
  });

  it("a concurrent duplicate create yields one success and HOLIDAY_EXISTS", async () => {
    const input = { date: "2039-04-04", name: "Race Day", type: "company" };
    const r = await Promise.allSettled([create(ctxA, input), create(ctxA, input)]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const failed = r.find((x) => x.status === "rejected") as PromiseRejectedResult;
    expect(failed.reason).toMatchObject({ code: "HOLIDAY_EXISTS" });
    expect(await list(ctxA, 2039)).toHaveLength(1);
  });

  it("seeds per tenant without touching another tenant", async () => {
    expect(await seed(ctxA, 2040)).toEqual({ created: 3 });
    expect(await list(ctxB, 2040)).toEqual([]);
    expect(await seed(ctxB, 2040)).toEqual({ created: 3 });
    expect(await list(ctxA, 2040)).toHaveLength(3);
  });

  it("workingDaysFor rejects a bad range before querying", async () => {
    const wd = (from: string, to: string) =>
      withTenant(ctxA.tenantId, (tx) => workingDaysFor(tx, ctxA.tenantId, from, to), t.appDb);
    expect(await rejection(wd("2036-06-10", "2036-06-09"))).toBeInstanceOf(ValidationError);
    expect(await rejection(wd("2036-01-01", "2037-06-01"))).toBeInstanceOf(ValidationError);
  });

  it("currentHolidayYear returns a plausible year for readers only", async () => {
    const reader = await ctxWithPermissions(t, a.tenantId, ["hrm.holiday.read"]);
    expect(await hol.currentHolidayYear(reader, t.appDb)).toBeGreaterThanOrEqual(2026);
    const none = await ctxWithPermissions(t, a.tenantId, ["hrm.holiday.manage"]);
    expect(await rejection(hol.currentHolidayYear(none, t.appDb))).toBeInstanceOf(ForbiddenError);
  });
});
