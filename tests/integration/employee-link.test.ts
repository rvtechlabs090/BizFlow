import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { invitations, memberships } from "@/modules/core/db/schema";
import { createMemoryMailer } from "@/modules/core/auth/mailer";
import { flushPendingMail } from "@/modules/core/auth/mailDispatch";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import { setMembershipEmployee } from "@/modules/core/users/service/employeeLink";
import { acceptInvitation, inviteUser } from "@/modules/core/users/service/invitations";
import { ContextCache } from "@/modules/core/tenancy/contextCache";
import { ctxFor as realCtxFor } from "./helpers/ctx";
import { ALL_CODES, addMember, auditRows, ctxFor, mkEmployee, provision, roleIdByKey } from "./helpers/membersFixture";
import { asTenant, createTestDatabase, pgCode, rejection, type TestDatabase } from "./helpers/db";

const STRONG = "purple monkey dishwasher";
const tokenOf = (text: string) => new URL(/https?:\/\/\S+/.exec(text)![0]).searchParams.get("token")!;

describe("employee login link", () => {
  let t: TestDatabase;
  let n = 0;
  beforeAll(async () => {
    t = await createTestDatabase();
    await seedCatalogs(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  const employeeOf = (tenantId: string, membershipId: string) =>
    asTenant(t.migratorDb, tenantId, async (tx) => {
      const [m] = await tx.select().from(memberships).where(eq(memberships.id, membershipId));
      return m!.employeeId;
    });

  it("links and unlinks; the loaded context follows after invalidation", async () => {
    const p = await provision(t);
    const m = await addMember(t, p.tenantId, ["employee"]);
    const emp = await mkEmployee(t, p.tenantId);
    const cache = new ContextCache();
    expect((await realCtxFor(t, m.userId, p.tenantId, cache)).employeeId).toBeUndefined();

    await setMembershipEmployee(p.ownerCtx, m.membershipId, emp, t.appDb, cache);
    expect(await employeeOf(p.tenantId, m.membershipId)).toBe(emp);
    // Same (warm) cache: only invalidation makes the new link visible.
    expect((await realCtxFor(t, m.userId, p.tenantId, cache)).employeeId).toBe(emp);
    expect(await auditRows(t, p.tenantId, "membership.employee_linked")).toHaveLength(1);

    expect((await realCtxFor(t, m.userId, p.tenantId, cache)).employeeId).toBe(emp);
    await setMembershipEmployee(p.ownerCtx, m.membershipId, null, t.appDb, cache);
    expect((await realCtxFor(t, m.userId, p.tenantId, cache)).employeeId).toBeUndefined();
    expect(await auditRows(t, p.tenantId, "membership.employee_unlinked")).toHaveLength(1);
  });

  it("linking a login that already has a different employee fails; same employee is idempotent; unlink then relink works", async () => {
    const p = await provision(t);
    const m = await addMember(t, p.tenantId, ["employee"]);
    const e1 = await mkEmployee(t, p.tenantId);
    const e2 = await mkEmployee(t, p.tenantId);
    await setMembershipEmployee(p.ownerCtx, m.membershipId, e1, t.appDb);
    const err = await rejection(setMembershipEmployee(p.ownerCtx, m.membershipId, e2, t.appDb));
    expect((err as ConflictError).code).toBe("MEMBERSHIP_ALREADY_LINKED");
    expect(await employeeOf(p.tenantId, m.membershipId)).toBe(e1);
    await setMembershipEmployee(p.ownerCtx, m.membershipId, e1, t.appDb);
    expect(await employeeOf(p.tenantId, m.membershipId)).toBe(e1);
    await setMembershipEmployee(p.ownerCtx, m.membershipId, null, t.appDb);
    await setMembershipEmployee(p.ownerCtx, m.membershipId, e2, t.appDb);
    expect(await employeeOf(p.tenantId, m.membershipId)).toBe(e2);
  });

  it("two concurrent links of one login to two employees: exactly one wins", async () => {
    const p = await provision(t);
    const m = await addMember(t, p.tenantId, ["employee"]);
    const e1 = await mkEmployee(t, p.tenantId);
    const e2 = await mkEmployee(t, p.tenantId);
    const results = await Promise.allSettled([
      setMembershipEmployee(p.ownerCtx, m.membershipId, e1, t.appDb),
      setMembershipEmployee(p.ownerCtx, m.membershipId, e2, t.appDb),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((lost.reason as ConflictError).code).toBe("MEMBERSHIP_ALREADY_LINKED");
    expect([e1, e2]).toContain(await employeeOf(p.tenantId, m.membershipId));
  });

  it("rejects changing your own link", async () => {
    const p = await provision(t);
    const err = await rejection(setMembershipEmployee(p.ownerCtx, p.ownerMembershipId, newId(), t.appDb));
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).code).toBe("SELF_LINK_CHANGE");
    expect(await employeeOf(p.tenantId, p.ownerMembershipId)).toBeNull();
    expect(await auditRows(t, p.tenantId, "membership.employee_linked")).toHaveLength(0);
  });

  it("rejects changing your own link when the id is upper-cased", async () => {
    const p = await provision(t);
    const err = await rejection(
      setMembershipEmployee(p.ownerCtx, p.ownerMembershipId.toUpperCase(), newId(), t.appDb),
    );
    expect((err as ConflictError).code).toBe("SELF_LINK_CHANGE");
    expect(await employeeOf(p.tenantId, p.ownerMembershipId)).toBeNull();
    expect(await auditRows(t, p.tenantId, "membership.employee_linked")).toHaveLength(0);
  });

  it("needs core.user.manage", async () => {
    const p = await provision(t);
    const m = await addMember(t, p.tenantId, ["employee"]);
    const ctx = ctxFor({ tenantId: p.tenantId, userId: p.ownerUserId, membershipId: p.ownerMembershipId }, ["core.user.read"]);
    const err = await rejection(setMembershipEmployee(ctx, m.membershipId, newId(), t.appDb));
    expect(err).toBeInstanceOf(ForbiddenError);
    expect((err as ForbiddenError).code).toBe("PERMISSION_DENIED");
  });

  it("a membership of another tenant is NotFound", async () => {
    const a = await provision(t);
    const b = await provision(t, "Other Co");
    const foreign = await addMember(t, b.tenantId, ["employee"]);
    expect(await rejection(setMembershipEmployee(a.ownerCtx, foreign.membershipId, newId(), t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(setMembershipEmployee(a.ownerCtx, "not-a-uuid", newId(), t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await employeeOf(b.tenantId, foreign.membershipId)).toBeNull();
    expect(await auditRows(t, a.tenantId, "membership.employee_linked")).toHaveLength(0);
    expect(await auditRows(t, b.tenantId, "membership.employee_linked")).toHaveLength(0);
  });

  it("one employee cannot be linked to two logins", async () => {
    const p = await provision(t);
    const m1 = await addMember(t, p.tenantId, ["employee"]);
    const m2 = await addMember(t, p.tenantId, ["employee"]);
    const emp = await mkEmployee(t, p.tenantId);
    await setMembershipEmployee(p.ownerCtx, m1.membershipId, emp, t.appDb);
    const err = await rejection(setMembershipEmployee(p.ownerCtx, m2.membershipId, emp, t.appDb));
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).code).toBe("EMPLOYEE_ALREADY_LINKED");
    expect(await employeeOf(p.tenantId, m2.membershipId)).toBeNull();
  });

  it("an employee id from another tenant is NotFound", async () => {
    const a = await provision(t);
    const b = await provision(t, "Other Co 2");
    const m = await addMember(t, a.tenantId, ["employee"]);
    const foreignEmp = await mkEmployee(t, b.tenantId);
    const err = await rejection(setMembershipEmployee(a.ownerCtx, m.membershipId, foreignEmp, t.appDb));
    expect(err).toBeInstanceOf(NotFoundError);
    expect(await employeeOf(a.tenantId, m.membershipId)).toBeNull();
  });

  async function invite(p: Awaited<ReturnType<typeof provision>>, employeeId: string) {
    const mailer = createMemoryMailer();
    const email = `link${++n}@example.com`;
    await inviteUser(
      p.ownerCtx,
      mailer,
      { email, roleIds: [await roleIdByKey(t, p.tenantId, "employee")], employeeId },
      t.appDb,
    );
    await flushPendingMail();
    return { email, token: tokenOf(mailer.outbox[mailer.outbox.length - 1]!.text) };
  }
  it("invite with employeeId needs core.user.manage as well as core.user.invite", async () => {
    const p = await provision(t);
    const roleIds = [await roleIdByKey(t, p.tenantId, "employee")];
    const base = { tenantId: p.tenantId, userId: p.ownerUserId, membershipId: p.ownerMembershipId };
    const inviteOnly = ctxFor(base, ALL_CODES.filter((c) => c !== "core.user.manage"));
    const err = await rejection(
      inviteUser(inviteOnly, createMemoryMailer(), { email: `x${++n}@example.com`, roleIds, employeeId: newId() }, t.appDb),
    );
    expect((err as ForbiddenError).code).toBe("PERMISSION_DENIED");
    // without employeeId, invite alone is fine
    await inviteUser(inviteOnly, createMemoryMailer(), { email: `y${++n}@example.com`, roleIds }, t.appDb);
    const both = ctxFor(base, ALL_CODES);
    await inviteUser(both, createMemoryMailer(), { email: `z${++n}@example.com`, roleIds, employeeId: await mkEmployee(t, p.tenantId) }, t.appDb);
  });

  const membershipByEmail = (tenantId: string) =>
    asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(memberships));

  it("an invitation carrying employeeId links on accept", async () => {
    const p = await provision(t);
    const emp = await mkEmployee(t, p.tenantId);
    const inv = await invite(p, emp);
    expect((await acceptInvitation(t.appDb, { token: inv.token, name: "New", password: STRONG })).ok).toBe(true);
    const linked = (await membershipByEmail(p.tenantId)).filter((m) => m.employeeId === emp);
    expect(linked).toHaveLength(1);
    expect(await auditRows(t, p.tenantId, "invitation.link_skipped")).toHaveLength(0);
  });

  it("accept still succeeds, unlinked, when the employee is already linked; audits link_skipped", async () => {
    const p = await provision(t);
    const m = await addMember(t, p.tenantId, ["employee"]);
    const emp = await mkEmployee(t, p.tenantId);
    await setMembershipEmployee(p.ownerCtx, m.membershipId, emp, t.appDb);
    const inv = await invite(p, emp);
    expect((await acceptInvitation(t.appDb, { token: inv.token, name: "New", password: STRONG })).ok).toBe(true);
    const all = await membershipByEmail(p.tenantId);
    expect(all.filter((x) => x.employeeId === emp)).toHaveLength(1);
    expect(all.filter((x) => x.tenantId === p.tenantId)).toHaveLength(3);
    expect(await auditRows(t, p.tenantId, "invitation.link_skipped")).toHaveLength(1);
  });
});

describe("invitation employee reference (FK present)", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase();
    await seedCatalogs(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("inviting with an employee that does not exist, or belongs to another tenant, is rejected and nothing is stored", async () => {
    const p = await provision(t);
    const other = await provision(t, "Other Co 3");
    const roleIds = [await roleIdByKey(t, p.tenantId, "employee")];
    const foreign = await mkEmployee(t, other.tenantId);
    for (const employeeId of [newId(), foreign]) {
      const err = await rejection(
        inviteUser(p.ownerCtx, createMemoryMailer(), { email: "ghost@example.com", roleIds, employeeId }, t.appDb),
      );
      expect(pgCode(err)).toBe("23503");
    }
    const rows = await asTenant(t.migratorDb, p.tenantId, (tx) => tx.select().from(invitations));
    expect(rows).toHaveLength(0);
  });
});
