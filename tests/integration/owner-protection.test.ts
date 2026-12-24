import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { membershipRoles, memberships } from "@/modules/core/db/schema";
import { createSession } from "@/modules/core/auth/session";
import { loadRequestContext } from "@/modules/core/tenancy/loadContext";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import { disableMember, setMemberRoles } from "@/modules/core/users/service/members";
import { newId } from "@/lib/ids";
import { addMember, auditRows, ctxFor, provision, roleIdByKey } from "./helpers/membersFixture";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";

describe("member management and last-owner protection", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase();
    await seedCatalogs(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  const rolesOf = (tenantId: string, membershipId: string) =>
    asTenant(t.migratorDb, tenantId, async (tx) =>
      (await tx.select().from(membershipRoles).where(eq(membershipRoles.membershipId, membershipId))).map((r) => r.roleId),
    );
  const statusOf = (tenantId: string, membershipId: string) =>
    asTenant(t.migratorDb, tenantId, async (tx) =>
      (await tx.select().from(memberships).where(eq(memberships.id, membershipId)))[0]!.status,
    );
  const isLastOwner = (e: unknown) => e instanceof ConflictError && e.code === "LAST_OWNER";

  it("refuses to demote or disable the only active Owner, and changes nothing", async () => {
    const p = await provision(t);
    const employee = await roleIdByKey(t, p.tenantId, "employee");
    const before = await rolesOf(p.tenantId, p.ownerMembershipId);
    expect(isLastOwner(await rejection(setMemberRoles(p.ownerCtx, p.ownerMembershipId, [employee], t.appDb)))).toBe(true);
    expect(isLastOwner(await rejection(disableMember(p.ownerCtx, p.ownerMembershipId, t.appDb)))).toBe(true);
    expect(await rolesOf(p.tenantId, p.ownerMembershipId)).toEqual(before);
    expect(await statusOf(p.tenantId, p.ownerMembershipId)).toBe("active");
  });

  it("succeeds once a second active Owner exists, then protects the remaining one", async () => {
    const p = await provision(t);
    const second = await addMember(t, p.tenantId, ["owner"]);
    const employee = await roleIdByKey(t, p.tenantId, "employee");
    await setMemberRoles(p.ownerCtx, second.membershipId, [employee], t.appDb);
    expect(await rolesOf(p.tenantId, second.membershipId)).toEqual([employee]);
    expect(isLastOwner(await rejection(disableMember(p.ownerCtx, p.ownerMembershipId, t.appDb)))).toBe(true);
    const third = await addMember(t, p.tenantId, ["owner"]);
    await disableMember(p.ownerCtx, third.membershipId, t.appDb);
    expect(await statusOf(p.tenantId, third.membershipId)).toBe("disabled");
    expect(isLastOwner(await rejection(disableMember(p.ownerCtx, p.ownerMembershipId, t.appDb)))).toBe(true);
  });

  it("a disabled Owner does not count as an active Owner", async () => {
    const p = await provision(t);
    await addMember(t, p.tenantId, ["owner"], "disabled");
    const employee = await roleIdByKey(t, p.tenantId, "employee");
    expect(isLastOwner(await rejection(setMemberRoles(p.ownerCtx, p.ownerMembershipId, [employee], t.appDb)))).toBe(true);
  });

  it("keeping the Owner role in a role change is fine for the last Owner", async () => {
    const p = await provision(t);
    const owner = await roleIdByKey(t, p.tenantId, "owner");
    const employee = await roleIdByKey(t, p.tenantId, "employee");
    await setMemberRoles(p.ownerCtx, p.ownerMembershipId, [owner, employee], t.appDb);
    expect(new Set(await rolesOf(p.tenantId, p.ownerMembershipId))).toEqual(new Set([owner, employee]));
  });

  it("concurrent demote/disable of the two remaining owners: exactly one succeeds", async () => {
    for (const mode of ["disable-disable", "demote-demote", "mixed"] as const) {
      const p = await provision(t, `Race ${mode}`);
      const second = await addMember(t, p.tenantId, ["owner"]);
      const ctx1 = p.ownerCtx;
      const ctx2 = ctxFor({ tenantId: p.tenantId, userId: second.userId, membershipId: second.membershipId });
      const employee = await roleIdByKey(t, p.tenantId, "employee");
      const demote = (c: typeof ctx1, id: string) => setMemberRoles(c, id, [employee], t.appDb);
      const disable = (c: typeof ctx1, id: string) => disableMember(c, id, t.appDb);
      const calls =
        mode === "disable-disable"
          ? [disable(ctx1, second.membershipId), disable(ctx2, p.ownerMembershipId)]
          : mode === "demote-demote"
            ? [demote(ctx1, second.membershipId), demote(ctx2, p.ownerMembershipId)]
            : [demote(ctx1, second.membershipId), disable(ctx2, p.ownerMembershipId)];
      const res = await Promise.allSettled(calls);
      expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const failed = res.find((r) => r.status === "rejected") as PromiseRejectedResult;
      // The loser fails either on LAST_OWNER, or (if the winner demoted the loser's actor first)
      // because its actor is no longer an Owner.
      expect(isLastOwner(failed.reason) || failed.reason instanceof ForbiddenError).toBe(true);
      const ownerRole = await roleIdByKey(t, p.tenantId, "owner");
      const activeOwners = await asTenant(t.migratorDb, p.tenantId, async (tx) => {
        const rows = await tx.select({ id: memberships.id, status: memberships.status, roleId: membershipRoles.roleId })
          .from(memberships).innerJoin(membershipRoles, eq(membershipRoles.membershipId, memberships.id));
        return rows.filter((r) => r.roleId === ownerRole && r.status === "active");
      });
      expect(activeOwners).toHaveLength(1);
    }
  });

  it("disabling takes effect on the very next request (membership cache invalidated)", async () => {
    const p = await provision(t);
    const m = await addMember(t, p.tenantId, ["business_admin"]);
    const { token } = await createSession(t.appDb, { userId: m.userId, tenantId: p.tenantId, kind: "tenant", ip: "1.1.1.1", userAgent: "ua" });
    const meta = { ip: "1.1.1.1", requestId: "r" };
    const ctx = await loadRequestContext(t.appDb, token, meta);
    expect(ctx.permissions.has("core.user.manage")).toBe(true);
    // Role change is visible immediately (cache busted).
    const employee = await roleIdByKey(t, p.tenantId, "employee");
    await setMemberRoles(p.ownerCtx, m.membershipId, [employee], t.appDb);
    expect((await loadRequestContext(t.appDb, token, meta)).permissions.has("core.user.manage")).toBe(false);
    await disableMember(p.ownerCtx, m.membershipId, t.appDb);
    const err = await rejection(loadRequestContext(t.appDb, token, meta));
    expect(err).toBeInstanceOf(ForbiddenError);
  });

  it("audits both mutations with before/after and no secrets", async () => {
    const p = await provision(t);
    const m = await addMember(t, p.tenantId, ["employee"]);
    const hr = await roleIdByKey(t, p.tenantId, "hr_officer");
    const employee = await roleIdByKey(t, p.tenantId, "employee");
    await setMemberRoles(p.ownerCtx, m.membershipId, [hr], t.appDb);
    await disableMember(p.ownerCtx, m.membershipId, t.appDb);
    const changed = await auditRows(t, p.tenantId, "member.roles_changed");
    expect(changed).toHaveLength(1);
    expect(changed[0]!.entityId).toBe(m.membershipId);
    expect(changed[0]!.actorUserId).toBe(p.ownerUserId);
    expect(changed[0]!.before).toMatchObject({ roleIds: [employee] });
    expect(changed[0]!.after).toMatchObject({ roleIds: [hr] });
    const dis = await auditRows(t, p.tenantId, "member.disabled");
    expect(dis).toHaveLength(1);
    expect(dis[0]!.before).toMatchObject({ status: "active" });
    expect(dis[0]!.after).toMatchObject({ status: "disabled" });
    expect(JSON.stringify([changed, dis])).not.toMatch(/password/i);
  });

  it("requires core.user.manage", async () => {
    const p = await provision(t);
    const m = await addMember(t, p.tenantId, ["employee"]);
    const weak = ctxFor({ tenantId: p.tenantId, userId: p.ownerUserId, membershipId: p.ownerMembershipId }, ["core.user.read", "core.user.invite", "core.dashboard.read"]);
    const employee = await roleIdByKey(t, p.tenantId, "employee");
    expect(await rejection(setMemberRoles(weak, m.membershipId, [employee], t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(disableMember(weak, m.membershipId, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(await statusOf(p.tenantId, m.membershipId)).toBe("active");
  });

  it("tenant A cannot touch tenant B's membership by id (NotFound); unknown ids are NotFound", async () => {
    const a = await provision(t, "Tenant A");
    const b = await provision(t, "Tenant B");
    const victim = await addMember(t, b.tenantId, ["employee"]);
    const employeeA = await roleIdByKey(t, a.tenantId, "employee");
    expect(await rejection(setMemberRoles(a.ownerCtx, victim.membershipId, [employeeA], t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(disableMember(a.ownerCtx, victim.membershipId, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(disableMember(a.ownerCtx, newId(), t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(disableMember(a.ownerCtx, "not-a-uuid", t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await statusOf(b.tenantId, victim.membershipId)).toBe("active");
  });

  it("validates role ids (own tenant only, at least one) and guards the Owner role", async () => {
    const a = await provision(t, "Tenant A2");
    const b = await provision(t, "Tenant B2");
    const m = await addMember(t, a.tenantId, ["employee"]);
    const foreign = await roleIdByKey(t, b.tenantId, "employee");
    expect(await rejection(setMemberRoles(a.ownerCtx, m.membershipId, [foreign], t.appDb))).toBeInstanceOf(ValidationError);
    expect(await rejection(setMemberRoles(a.ownerCtx, m.membershipId, [], t.appDb))).toBeInstanceOf(ValidationError);
    expect(await rejection(setMemberRoles(a.ownerCtx, m.membershipId, [newId()], t.appDb))).toBeInstanceOf(ValidationError);
    const manager = ctxFor({ tenantId: a.tenantId, userId: a.ownerUserId, membershipId: a.ownerMembershipId }, ["core.user.manage"]);
    const ownerRole = await roleIdByKey(t, a.tenantId, "owner");
    expect(await rejection(setMemberRoles(manager, m.membershipId, [ownerRole], t.appDb))).toBeInstanceOf(ForbiddenError);
    await setMemberRoles(a.ownerCtx, m.membershipId, [ownerRole], t.appDb);
  });

  it("rank: a user manager cannot escalate themselves or touch Owners unless they are an Owner", async () => {
    const p = await provision(t);
    const admin = await addMember(t, p.tenantId, ["business_admin"]);
    const adminCtx = ctxFor({ tenantId: p.tenantId, userId: admin.userId, membershipId: admin.membershipId }, ["core.user.manage", "core.dashboard.read"]);
    const owner = await roleIdByKey(t, p.tenantId, "owner");
    const adminRole = await roleIdByKey(t, p.tenantId, "business_admin");
    const employee = await roleIdByKey(t, p.tenantId, "employee");
    const target = await addMember(t, p.tenantId, ["employee"]);
    // Self change is blocked without core.role.manage.
    const self = await rejection(setMemberRoles(adminCtx, admin.membershipId, [owner], t.appDb));
    expect((self as ForbiddenError).code).toBe("SELF_ROLE_CHANGE");
    // Granting a role wider than the caller's own permissions is blocked.
    const wide = await rejection(setMemberRoles(adminCtx, target.membershipId, [adminRole], t.appDb));
    expect((wide as ForbiddenError).code).toBe("GRANT_EXCEEDS_OWN_PERMISSIONS");
    // Roles within the caller's permissions are fine.
    await setMemberRoles(adminCtx, target.membershipId, [employee], t.appDb);
    // A second Owner exists, but a non-Owner cannot demote or disable an Owner.
    const second = await addMember(t, p.tenantId, ["owner"]);
    const fullAdmin = ctxFor({ tenantId: p.tenantId, userId: admin.userId, membershipId: admin.membershipId });
    for (const call of [
      () => setMemberRoles(fullAdmin, second.membershipId, [employee], t.appDb),
      () => disableMember(fullAdmin, second.membershipId, t.appDb),
      () => disableMember(adminCtx, second.membershipId, t.appDb),
    ]) {
      const e = await rejection(call());
      expect((e as ForbiddenError).code).toBe("OWNER_ROLE_RESTRICTED");
    }
    expect(await statusOf(p.tenantId, second.membershipId)).toBe("active");
    // An Owner can do all of it.
    await setMemberRoles(p.ownerCtx, admin.membershipId, [adminRole, employee], t.appDb);
    await disableMember(p.ownerCtx, second.membershipId, t.appDb);
  });
});
