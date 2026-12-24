import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { membershipRoles, rolePermissions } from "@/modules/core/db/schema";
import { createSession } from "@/modules/core/auth/session";
import { loadRequestContext } from "@/modules/core/tenancy/loadContext";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import { createRole, listRoles, updateRolePermissions } from "@/modules/core/users/service/roles";
import { addMember, auditRows, ctxFor, provision, roleIdByKey } from "./helpers/membersFixture";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";

describe("roles", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase();
    await seedCatalogs(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  const grants = (tenantId: string, roleId: string) =>
    asTenant(t.migratorDb, tenantId, async (tx) =>
      (await tx.select().from(rolePermissions).where(eq(rolePermissions.roleId, roleId)))
        .map((r) => `${r.permissionCode}:${r.scope}`).sort(),
    );
  const weakCtx = (p: Awaited<ReturnType<typeof provision>>) =>
    ctxFor({ tenantId: p.tenantId, userId: p.ownerUserId, membershipId: p.ownerMembershipId }, ["core.dashboard.read"]);

  it("listRoles returns this tenant's roles with permissions", async () => {
    const p = await provision(t);
    const other = await provision(t, "Other Co");
    await createRole(other.ownerCtx, { name: "Foreign Role", permissions: [] }, t.appDb);
    const rs = await listRoles(p.ownerCtx, t.appDb);
    expect(rs).toHaveLength(11);
    const owner = rs.find((r) => r.key === "owner")!;
    expect(owner.isSystem).toBe(true);
    expect(owner.permissions.length).toBeGreaterThan(5);
    expect(rs.find((r) => r.name === "Foreign Role")).toBeUndefined();
    // Inviters/user managers need the list too.
    const inviter = ctxFor({ tenantId: p.tenantId, userId: p.ownerUserId, membershipId: p.ownerMembershipId }, ["core.user.invite"]);
    expect(await listRoles(inviter, t.appDb)).toHaveLength(11);
    expect(await rejection(listRoles(weakCtx(p), t.appDb))).toBeInstanceOf(ForbiddenError);
  });

  it("createRole stores permissions, audits, and rejects duplicate names case-insensitively", async () => {
    const p = await provision(t);
    const r = await createRole(p.ownerCtx, {
      name: "  Shift Lead  ",
      permissions: [{ code: "core.user.read", scope: "own" }, { code: "core.dashboard.read", scope: "all" }],
    }, t.appDb);
    expect(await grants(p.tenantId, r.id)).toEqual(["core.dashboard.read:all", "core.user.read:own"]);
    const created = await auditRows(t, p.tenantId, "role.created");
    expect(created).toHaveLength(1);
    expect(created[0]!.entityId).toBe(r.id);
    for (const name of ["shift lead", "SHIFT LEAD ", "owner", "Business Administrator"]) {
      const err = await rejection(createRole(p.ownerCtx, { name, permissions: [] }, t.appDb));
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as ConflictError).code).toBe("ROLE_NAME_TAKEN");
    }
    // Same name in another tenant is fine.
    const q = await provision(t, "Q Co");
    await createRole(q.ownerCtx, { name: "Shift Lead", permissions: [] }, t.appDb);
  });

  it("concurrent createRole with the same name: exactly one wins", async () => {
    const p = await provision(t);
    const res = await Promise.allSettled([
      createRole(p.ownerCtx, { name: "Racer", permissions: [] }, t.appDb),
      createRole(p.ownerCtx, { name: "racer", permissions: [] }, t.appDb),
    ]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(((res.find((r) => r.status === "rejected") as PromiseRejectedResult).reason as ConflictError).code).toBe("ROLE_NAME_TAKEN");
  });

  it("validates name, permission codes and scopes", async () => {
    const p = await provision(t);
    const bad = async (input: Parameters<typeof createRole>[1]) => {
      const e = await rejection(createRole(p.ownerCtx, input, t.appDb));
      expect(e).toBeInstanceOf(ValidationError);
      return e as ValidationError;
    };
    await bad({ name: "x", permissions: [] });
    await bad({ name: "y".repeat(61), permissions: [] });
    await bad({ name: "   ", permissions: [] });
    const unknown = await bad({ name: "Bad Code", permissions: [{ code: "core.nope.read", scope: "all" }] });
    expect(JSON.stringify(unknown.fieldErrors)).toContain("core.nope.read");
    await bad({ name: "Bad Scope", permissions: [{ code: "core.user.read", scope: "galaxy" as never }] });
    // core.user.invite does not support scope: only 'all' is allowed.
    await bad({ name: "Bad Scope 2", permissions: [{ code: "core.user.invite", scope: "own" }] });
    await bad({ name: "Dup", permissions: [{ code: "core.user.read", scope: "all" }, { code: "core.user.read", scope: "own" }] });
    expect((await listRoles(p.ownerCtx, t.appDb)).some((r) => ["Bad Code", "Dup"].includes(r.name))).toBe(false);
    // scoped permission accepts every scope
    for (const [i, scope] of (["own", "department", "branch", "all"] as const).entries()) {
      await createRole(p.ownerCtx, { name: `Scoped ${i}`, permissions: [{ code: "core.user.read", scope }] }, t.appDb);
    }
  });

  it("updateRolePermissions replaces the set, audits, and the change reaches members immediately", async () => {
    const p = await provision(t);
    const role = await createRole(p.ownerCtx, { name: "Helper", permissions: [{ code: "core.dashboard.read", scope: "all" }] }, t.appDb);
    const m = await addMember(t, p.tenantId, []);
    await asTenant(t.migratorDb, p.tenantId, async (tx) => {
      await tx.insert(membershipRoles).values({ tenantId: p.tenantId, membershipId: m.membershipId, roleId: role.id });
    });
    const { token } = await createSession(t.appDb, { userId: m.userId, tenantId: p.tenantId, kind: "tenant", ip: "1.1.1.1", userAgent: "ua" });
    const meta = { ip: "1.1.1.1", requestId: "r" };
    expect((await loadRequestContext(t.appDb, token, meta)).permissions.has("core.user.invite")).toBe(false);
    await updateRolePermissions(p.ownerCtx, role.id, [{ code: "core.user.invite", scope: "all" }, { code: "core.user.read", scope: "branch" }], t.appDb);
    expect(await grants(p.tenantId, role.id)).toEqual(["core.user.invite:all", "core.user.read:branch"]);
    const ctx = await loadRequestContext(t.appDb, token, meta);
    expect(ctx.permissions.has("core.user.invite")).toBe(true);
    expect(ctx.permissions.has("core.dashboard.read")).toBe(false);
    const up = await auditRows(t, p.tenantId, "role.permissions_updated");
    expect(up).toHaveLength(1);
    expect(up[0]!.before).toBeTruthy();
    expect(up[0]!.after).toBeTruthy();
  });

  it("template roles other than Owner are editable; Owner is immutable", async () => {
    const p = await provision(t);
    const admin = await roleIdByKey(t, p.tenantId, "business_admin");
    await updateRolePermissions(p.ownerCtx, admin, [{ code: "core.dashboard.read", scope: "all" }], t.appDb);
    expect(await grants(p.tenantId, admin)).toEqual(["core.dashboard.read:all"]);
    const owner = await roleIdByKey(t, p.tenantId, "owner");
    const before = await grants(p.tenantId, owner);
    const err = await rejection(updateRolePermissions(p.ownerCtx, owner, [{ code: "core.dashboard.read", scope: "all" }], t.appDb));
    expect(err).toBeInstanceOf(ForbiddenError);
    expect((err as ForbiddenError).code).toBe("ROLE_IMMUTABLE");
    expect(await grants(p.tenantId, owner)).toEqual(before);
  });

  it("invalid update input leaves the role untouched", async () => {
    const p = await provision(t);
    const role = await createRole(p.ownerCtx, { name: "Keep Me", permissions: [{ code: "core.dashboard.read", scope: "all" }] }, t.appDb);
    expect(await rejection(updateRolePermissions(p.ownerCtx, role.id, [{ code: "core.zzz.read", scope: "all" }], t.appDb))).toBeInstanceOf(ValidationError);
    expect(await grants(p.tenantId, role.id)).toEqual(["core.dashboard.read:all"]);
  });

  it("requires core.role.manage for create and update", async () => {
    const p = await provision(t);
    const role = await roleIdByKey(t, p.tenantId, "employee");
    const w = weakCtx(p);
    expect(await rejection(createRole(w, { name: "Nope Role", permissions: [] }, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(updateRolePermissions(w, role, [], t.appDb))).toBeInstanceOf(ForbiddenError);
    const inviteOnly = ctxFor({ tenantId: p.tenantId, userId: p.ownerUserId, membershipId: p.ownerMembershipId }, ["core.user.invite", "core.user.manage"]);
    expect(await rejection(createRole(inviteOnly, { name: "Nope Role", permissions: [] }, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect((await listRoles(p.ownerCtx, t.appDb)).some((r) => r.name === "Nope Role")).toBe(false);
  });

  it("tenant A cannot edit tenant B's role by id (NotFound); unknown ids are NotFound", async () => {
    const a = await provision(t, "A Co");
    const b = await provision(t, "B Co");
    const foreign = await roleIdByKey(t, b.tenantId, "employee");
    const before = await grants(b.tenantId, foreign);
    expect(await rejection(updateRolePermissions(a.ownerCtx, foreign, [], t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(updateRolePermissions(a.ownerCtx, newId(), [], t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(updateRolePermissions(a.ownerCtx, "nope", [], t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await grants(b.tenantId, foreign)).toEqual(before);
  });

  it("a role manager cannot create or grant permissions beyond their own", async () => {
    const p = await provision(t);
    const limited = ctxFor(
      { tenantId: p.tenantId, userId: p.ownerUserId, membershipId: p.ownerMembershipId },
      ["core.role.manage", "core.dashboard.read"],
    );
    const code = async (fn: () => Promise<unknown>) => ((await rejection(fn())) as ForbiddenError).code;
    expect(await code(() => createRole(limited, { name: "Sneaky", permissions: [{ code: "core.user.manage", scope: "all" }] }, t.appDb))).toBe("GRANT_EXCEEDS_OWN_PERMISSIONS");
    const ok = await createRole(limited, { name: "Modest", permissions: [{ code: "core.dashboard.read", scope: "all" }] }, t.appDb);
    expect(await code(() => updateRolePermissions(limited, ok.id, [{ code: "core.tenant.manage", scope: "all" }], t.appDb))).toBe("GRANT_EXCEEDS_OWN_PERMISSIONS");
    expect(await grants(p.tenantId, ok.id)).toEqual(["core.dashboard.read:all"]);
    // Owner holds everything and can grant anything.
    await updateRolePermissions(p.ownerCtx, ok.id, [{ code: "core.tenant.manage", scope: "all" }], t.appDb);
  });
});
