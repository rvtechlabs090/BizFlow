import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { auditLogs } from "@/modules/core/db/schema";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import type { RequestContext } from "@/modules/core/tenancy/context";
import * as lt from "@/modules/hrm/service/leaveTypes";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";
import { ctxFor, ctxWithPermissions, provisionWithOwner } from "./helpers/ctx";

let t: TestDatabase;
const db = () => t.appDb;

describe("hrm leave types, policies and settings", () => {
  let a: Awaited<ReturnType<typeof provisionWithOwner>>;
  let b: Awaited<ReturnType<typeof provisionWithOwner>>;
  let ctxA: RequestContext;
  let ctxB: RequestContext;
  let employee: RequestContext;

  const audits = (tenantId: string, action: string) =>
    asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(auditLogs).where(and(eq(auditLogs.action, action))));

  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 8 });
    await seedCatalogs(t.migratorDb);
    a = await provisionWithOwner(t, "Acme", "starter");
    b = await provisionWithOwner(t, "Beta", "starter");
    ctxA = await ctxFor(t, a.ownerUserId, a.tenantId);
    ctxB = await ctxFor(t, b.ownerUserId, b.tenantId);
    employee = await ctxWithPermissions(t, a.tenantId, ["hrm.leave.apply"]);
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("creates with an uppercased code, lists, updates (changed fields only) and cannot change the code", async () => {
    const x = await lt.createLeaveType(ctxA, { name: "Study", code: "study", annualDays: 3 }, db());
    expect(x).toMatchObject({ code: "STUDY", annualDays: 3, active: true, paid: true });
    expect((await lt.listLeaveTypes(ctxA, {}, db())).map((r) => r.code)).toContain("STUDY");
    const u = await lt.updateLeaveType(ctxA, x.id, { annualDays: 4.5, halfDayAllowed: true }, db());
    expect(u).toMatchObject({ annualDays: 4.5, halfDayAllowed: true });
    const rows = (await audits(a.tenantId, "leave_type.updated")).filter((r) => r.entityId === x.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toEqual({ annualDays: 4.5, halfDayAllowed: true });
    expect(rows[0]!.before).toEqual({ annualDays: 3, halfDayAllowed: false });
    expect(await rejection(lt.updateLeaveType(ctxA, x.id, { code: "OTHER" }, db()))).toBeInstanceOf(ValidationError);
    expect((await audits(a.tenantId, "leave_type.created")).some((r) => r.entityId === x.id)).toBe(true);
  });

  it("refuses a duplicate code case-insensitively and half-day violations", async () => {
    await lt.createLeaveType(ctxA, { name: "Dup", code: "DUP" }, db());
    const e = await rejection(lt.createLeaveType(ctxA, { name: "Dup2", code: "dup" }, db()));
    expect(e).toBeInstanceOf(ConflictError);
    expect((e as ConflictError).code).toBe("LEAVE_TYPE_CODE_TAKEN");
    expect(await rejection(lt.createLeaveType(ctxA, { name: "Bad", code: "BAD1", annualDays: 1.3 }, db()))).toBeInstanceOf(ValidationError);
  });

  it("an employee lists active types but cannot create, update, see inactive, or manage policies/settings", async () => {
    const x = await lt.createLeaveType(ctxA, { name: "Hidden", code: "HID" }, db());
    await lt.deactivateLeaveType(ctxA, x.id, db());
    const list = await lt.listLeaveTypes(employee, {}, db());
    expect(list.some((r) => r.code === "HID")).toBe(false);
    expect((await lt.listLeaveTypes(ctxA, { includeInactive: true }, db())).some((r) => r.code === "HID")).toBe(true);
    expect(await rejection(lt.listLeaveTypes(employee, { includeInactive: true }, db()))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(lt.createLeaveType(employee, { name: "N", code: "N" }, db()))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(lt.updateLeaveType(employee, x.id, { name: "Z" }, db()))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(lt.updateHrmSettings(employee, { weeklyOffDays: [7] }, db()))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(lt.seedLeaveTemplate(employee, db()))).toBeInstanceOf(ForbiddenError);
    expect(await lt.getHrmSettings(employee, db())).toEqual({ weeklyOffDays: [6, 7] });
    const holidayOnly = await ctxWithPermissions(t, a.tenantId, ["hrm.holiday.read"]);
    expect(await lt.getHrmSettings(holidayOnly, db())).toEqual({ weeklyOffDays: [6, 7] });
    const none = await ctxWithPermissions(t, a.tenantId, ["hrm.employee.read"]);
    expect(await rejection(lt.listLeaveTypes(none, {}, db()))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(lt.getHrmSettings(none, db()))).toBeInstanceOf(ForbiddenError);
  });

  it("deactivate and activate are audited and idempotent", async () => {
    const x = await lt.createLeaveType(ctxA, { name: "Toggle", code: "TOG" }, db());
    expect((await lt.deactivateLeaveType(ctxA, x.id, db())).active).toBe(false);
    await lt.deactivateLeaveType(ctxA, x.id, db());
    expect((await lt.activateLeaveType(ctxA, x.id, db())).active).toBe(true);
    expect((await audits(a.tenantId, "leave_type.deactivated")).filter((r) => r.entityId === x.id)).toHaveLength(1);
    expect((await audits(a.tenantId, "leave_type.activated")).filter((r) => r.entityId === x.id)).toHaveLength(1);
  });

  it("policies: upsert by rule, list, delete; audit", async () => {
    const x = await lt.createLeaveType(ctxA, { name: "Pol", code: "POL", annualDays: 10 }, db());
    const p1 = await lt.upsertPolicy(ctxA, x.id, { employmentType: null, minTenureMonths: 12, days: 14 }, db());
    const p2 = await lt.upsertPolicy(ctxA, x.id, { employmentType: null, minTenureMonths: 12, days: 15 }, db());
    expect(p2.id).toBe(p1.id);
    expect(p2.days).toBe(15);
    await lt.upsertPolicy(ctxA, x.id, { employmentType: "contract", minTenureMonths: 0, days: 5 }, db());
    expect(await lt.listPolicies(ctxA, x.id, db())).toHaveLength(2);
    await lt.deletePolicy(ctxA, p1.id, db());
    expect(await lt.listPolicies(ctxA, x.id, db())).toHaveLength(1);
    expect((await audits(a.tenantId, "leave_policy.deleted")).some((r) => r.entityId === p1.id)).toBe(true);
    expect(await rejection(lt.upsertPolicy(ctxA, x.id, { employmentType: null, minTenureMonths: 0, days: 0.7 }, db()))).toBeInstanceOf(ValidationError);
  });

  it("cross-tenant and malformed ids are NotFound", async () => {
    const x = await lt.createLeaveType(ctxA, { name: "Iso", code: "ISO" }, db());
    const p = await lt.upsertPolicy(ctxA, x.id, { employmentType: null, minTenureMonths: 0, days: 1 }, db());
    for (const fn of [
      () => lt.updateLeaveType(ctxB, x.id, { name: "Z" }, db()),
      () => lt.deactivateLeaveType(ctxB, x.id, db()),
      () => lt.activateLeaveType(ctxB, x.id, db()),
      () => lt.listPolicies(ctxB, x.id, db()),
      () => lt.upsertPolicy(ctxB, x.id, { employmentType: null, minTenureMonths: 0, days: 1 }, db()),
      () => lt.deletePolicy(ctxB, p.id, db()),
      () => lt.updateLeaveType(ctxA, "not-a-uuid", { name: "Z" }, db()),
      () => lt.deactivateLeaveType(ctxA, "nope", db()),
      () => lt.listPolicies(ctxA, "nope", db()),
      () => lt.deletePolicy(ctxA, "nope", db()),
      () => lt.updateLeaveType(ctxA, newId(), { name: "Z" }, db()),
    ]) {
      expect(await rejection(fn())).toBeInstanceOf(NotFoundError);
    }
    expect((await lt.listLeaveTypes(ctxB, {}, db())).some((r) => r.code === "ISO")).toBe(false);
  });

  it("seedLeaveTemplate is idempotent and the code lock makes concurrent seeding safe", async () => {
    const [r1, r2, r3] = await Promise.all([lt.seedLeaveTemplate(ctxB, db()), lt.seedLeaveTemplate(ctxB, db()), lt.seedLeaveTemplate(ctxB, db())]);
    const all = [...r1.created, ...r2.created, ...r3.created].sort();
    expect(all).toEqual(["ANNUAL", "CASUAL", "NOPAY", "SICK"]);
    expect((await lt.seedLeaveTemplate(ctxB, db())).created).toEqual([]);
    const types = await lt.listLeaveTypes(ctxB, {}, db());
    expect(types.find((x) => x.code === "NOPAY")).toMatchObject({ paid: false, allowNegative: true, annualDays: 0 });
    expect(types.find((x) => x.code === "SICK")).toMatchObject({ annualDays: 7, requiresDocumentAfterDays: 2 });
    expect(types.find((x) => x.code === "ANNUAL")).toMatchObject({ annualDays: 14, accrualMethod: "prorated", carryForwardMax: 0 });
  });

  it("concurrent creates of one code settle once", async () => {
    const rs = await Promise.allSettled(Array.from({ length: 6 }, () => lt.createLeaveType(ctxA, { name: "Race", code: "RACE" }, db())));
    expect(rs.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of rs) if (r.status === "rejected") expect(r.reason).toBeInstanceOf(ConflictError);
  });

  it("settings: defaults, collapse and sort, validation, audit", async () => {
    expect(await lt.getHrmSettings(ctxA, db())).toEqual({ weeklyOffDays: [6, 7] });
    expect(await lt.updateHrmSettings(ctxA, { weeklyOffDays: [7, 5, 7] }, db())).toEqual({ weeklyOffDays: [5, 7] });
    expect(await lt.getHrmSettings(ctxA, db())).toEqual({ weeklyOffDays: [5, 7] });
    expect(await lt.getHrmSettings(ctxB, db())).toEqual({ weeklyOffDays: [6, 7] });
    expect(await rejection(lt.updateHrmSettings(ctxA, { weeklyOffDays: [0] }, db()))).toBeInstanceOf(ValidationError);
    expect(await rejection(lt.updateHrmSettings(ctxA, { weeklyOffDays: [8] }, db()))).toBeInstanceOf(ValidationError);
    const rows = await audits(a.tenantId, "hrm_settings.updated");
    expect(rows[0]!.after).toEqual({ weeklyOffDays: [5, 7] });
    expect(rows[0]!.before).toEqual({ weeklyOffDays: [6, 7] });
    expect(await rejection(lt.updateHrmSettings(ctxA, { weeklyOffDays: [1, 2, 3, 4, 5, 6, 7] }, db()))).toBeInstanceOf(ValidationError);
  });

  describe("resolveEntitlement", () => {
    const type = { annualDays: 10 };
    const emp = { employmentType: "permanent" as const, joinedOn: "2020-01-01" };
    const pol = (employmentType: "permanent" | "contract" | null, minTenureMonths: number, days: number) => ({ employmentType, minTenureMonths, days });
    it("falls back to annual_days", () => {
      expect(lt.resolveEntitlement(null, emp, type, [], 2026)).toBe(10);
      expect(lt.resolveEntitlement(null, emp, type, [pol("contract", 0, 3)], 2026)).toBe(10);
    });
    it("type-specific beats null at the same tenure; higher tenure band wins", () => {
      expect(lt.resolveEntitlement(null, emp, type, [pol(null, 0, 11), pol("permanent", 0, 12)], 2026)).toBe(12);
      expect(lt.resolveEntitlement(null, emp, type, [pol("permanent", 0, 12), pol(null, 12, 14), pol(null, 60, 18)], 2026)).toBe(18);
    });
    it("a lower-tenure type-specific policy loses to a higher-tenure null policy", () => {
      expect(lt.resolveEntitlement(null, emp, type, [pol("permanent", 0, 12), pol(null, 12, 14)], 2026)).toBe(14);
    });
    it("tenure edges on 1 January", () => {
      const ps = [pol(null, 0, 7), pol(null, 12, 14)];
      const at = (joinedOn: string) => lt.resolveEntitlement(null, { employmentType: "permanent", joinedOn }, type, ps, 2026);
      expect(at("2025-01-02")).toBe(7); // 11 months
      expect(at("2025-01-31")).toBe(7); // 11 months
      expect(at("2025-01-01")).toBe(14); // 12 months
      expect(at("2026-01-02")).toBe(7); // joined after 1 Jan: only the min 0 band
    });
    it("measures tenure on 1 January of the year", () => {
      const e = { employmentType: "permanent" as const, joinedOn: "2025-03-15" };
      const ps = [pol(null, 0, 7), pol(null, 12, 14)];
      expect(lt.resolveEntitlement(null, e, type, ps, 2026)).toBe(7); // 9 months on 1 Jan 2026
      expect(lt.resolveEntitlement(null, e, type, ps, 2027)).toBe(14); // 21 months
      expect(lt.resolveEntitlement(null, { ...e, joinedOn: "2025-01-01" }, type, ps, 2026)).toBe(14); // exactly 12
      expect(lt.resolveEntitlement(null, { ...e, joinedOn: "2026-06-01" }, type, ps, 2026)).toBe(7); // joins later
    });
  });
});
