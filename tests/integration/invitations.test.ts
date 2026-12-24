import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { env } from "@/lib/env";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/errors";
import { invitations, membershipRoles, memberships, plans, users } from "@/modules/core/db/schema";
import { createMemoryMailer } from "@/modules/core/auth/mailer";
import { flushPendingMail } from "@/modules/core/auth/mailDispatch";
import { hashToken } from "@/modules/core/auth/tokens";
import { hashPassword, verifyPassword } from "@/modules/core/auth/password";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import { acceptInvitation, inviteUser } from "@/modules/core/users/service/invitations";
import { listMembers } from "@/modules/core/users/service/members";
import { addMember, auditRows, ctxFor, mkUser, provision, roleIdByKey } from "./helpers/membersFixture";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";

const STRONG = "purple monkey dishwasher";
const DAY = 86_400_000;
const tokenOf = (text: string) => new URL(/https?:\/\/\S+/.exec(text)![0]).searchParams.get("token")!;

describe("invitations", () => {
  let t: TestDatabase;
  let n = 0;
  const email = (l = "invitee") => `${l}${++n}@Example.com `;
  const norm = (e: string) => e.trim().toLowerCase();

  beforeAll(async () => {
    t = await createTestDatabase();
    await seedCatalogs(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  async function invite(
    p: Awaited<ReturnType<typeof provision>>,
    over: { email?: string; roleKeys?: string[] } = {},
    mailer = createMemoryMailer(),
    now?: () => Date,
  ) {
    const roleIds = await Promise.all((over.roleKeys ?? ["employee"]).map((k) => roleIdByKey(t, p.tenantId, k)));
    const e = over.email ?? email();
    const r = await inviteUser(p.ownerCtx, mailer, { email: e, roleIds }, t.appDb, now);
    await flushPendingMail();
    const msg = mailer.outbox[mailer.outbox.length - 1]!;
    return { ...r, token: tokenOf(msg.text), msg, email: norm(e), roleIds, mailer };
  }

  it("invite sends a mail whose token hash matches the DB row; raw token never stored", async () => {
    const p = await provision(t);
    const inv = await invite(p, { roleKeys: ["employee", "hr_officer"] });
    expect(inv.msg.to).toBe(inv.email);
    expect(inv.msg.text).toContain(`${env.APP_URL.replace(/\/+$/, "")}/accept-invite?token=`);
    const [tenantId, secret] = inv.token.split(".");
    expect(tenantId).toBe(p.tenantId);
    const rows = await asTenant(t.migratorDb, p.tenantId, (tx) => tx.select().from(invitations));
    const row = rows.find((r) => r.id === inv.invitationId)!;
    expect(row.tokenHash).toBe(hashToken(secret!));
    expect(JSON.stringify(row)).not.toContain(secret!);
    expect(row.email).toBe(inv.email);
    expect(new Set(row.roleIds)).toEqual(new Set(inv.roleIds));
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeGreaterThan(6.9 * DAY);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeLessThan(7.1 * DAY);
    const audit = await auditRows(t, p.tenantId, "invitation_sent");
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0])).not.toContain(secret!);
  });

  it("invite HTML-escapes the business name in the mail", async () => {
    const p = await provision(t, "<b>Evil</b> & Co");
    const inv = await invite(p);
    expect(inv.msg.html).not.toContain("<b>Evil</b>");
    expect(inv.msg.html).toContain("&lt;b&gt;Evil&lt;/b&gt;");
  });

  it("invite -> accept creates an active, verified user with the chosen roles", async () => {
    const p = await provision(t);
    const inv = await invite(p, { roleKeys: ["employee", "hr_officer"] });
    const r = await acceptInvitation(t.appDb, { token: inv.token, name: "New Person", password: STRONG });
    expect(r).toEqual({ ok: true });
    const [u] = await t.migratorDb.select().from(users).where(eq(users.email, inv.email));
    expect(u!.status).toBe("active");
    expect(u!.name).toBe("New Person");
    expect(u!.emailVerifiedAt).not.toBeNull();
    expect(await verifyPassword(u!.passwordHash!, STRONG)).toBe(true);
    await asTenant(t.migratorDb, p.tenantId, async (tx) => {
      const [m] = await tx.select().from(memberships).where(eq(memberships.userId, u!.id));
      expect(m!.status).toBe("active");
      expect(m!.invitedBy).toBe(p.ownerUserId);
      const rs = await tx.select().from(membershipRoles).where(eq(membershipRoles.membershipId, m!.id));
      expect(new Set(rs.map((x) => x.roleId))).toEqual(new Set(inv.roleIds));
    });
    const audit = await auditRows(t, p.tenantId, "invitation.accepted");
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actorUserId).toBe(u!.id);
    expect(JSON.stringify(audit[0])).not.toContain(STRONG);
  });

  it("same token twice, expired, wrong tenant prefix, malformed and revoked all fail identically", async () => {
    const p = await provision(t);
    const other = await provision(t, "Other Co");
    const inv = await invite(p);
    const secret = inv.token.split(".")[1]!;
    const ok = await acceptInvitation(t.appDb, { token: inv.token, name: "A", password: STRONG });
    expect(ok).toEqual({ ok: true });
    const reused = await acceptInvitation(t.appDb, { token: inv.token, name: "A", password: STRONG });

    const inv2 = await invite(p);
    const expired = await acceptInvitation(
      t.appDb,
      { token: inv2.token, name: "B", password: STRONG },
      () => new Date(Date.now() + 8 * DAY),
    );

    const inv3 = await invite(p);
    const wrongTenant = await acceptInvitation(t.appDb, {
      token: `${other.tenantId}.${inv3.token.split(".")[1]}`,
      name: "C",
      password: STRONG,
    });
    const malformed = await acceptInvitation(t.appDb, { token: "garbage", name: "D", password: STRONG });
    const noSecret = await acceptInvitation(t.appDb, { token: `${p.tenantId}.`, name: "D", password: STRONG });
    const badTenantId = await acceptInvitation(t.appDb, { token: `not-a-uuid.${secret}`, name: "D", password: STRONG });

    // Re-invite revokes the previous pending invitation.
    const first = await invite(p, { email: "again@x.test" });
    const second = await invite(p, { email: "again@x.test" });
    const revoked = await acceptInvitation(t.appDb, { token: first.token, name: "E", password: STRONG });
    const fresh = await acceptInvitation(t.appDb, { token: second.token, name: "E", password: STRONG });

    for (const r of [reused, expired, wrongTenant, malformed, noSecret, badTenantId, revoked]) {
      expect(r).toEqual({ ok: false });
    }
    expect(fresh).toEqual({ ok: true });
    // The wrong-prefix attempt did not consume the real invitation.
    expect(await acceptInvitation(t.appDb, { token: inv3.token, name: "C", password: STRONG })).toEqual({ ok: true });
  });

  it("weak password -> ValidationError and the token stays usable; missing name/password too", async () => {
    const p = await provision(t);
    const inv = await invite(p);
    const weak = await rejection(acceptInvitation(t.appDb, { token: inv.token, name: "W", password: "short" }));
    expect(weak).toBeInstanceOf(ValidationError);
    expect((weak as ValidationError).fieldErrors.password).toBeDefined();
    const noPw = await rejection(acceptInvitation(t.appDb, { token: inv.token, name: "W" }));
    expect(noPw).toBeInstanceOf(ValidationError);
    const noName = await rejection(acceptInvitation(t.appDb, { token: inv.token, password: STRONG }));
    expect(noName).toBeInstanceOf(ValidationError);
    const rows = await asTenant(t.migratorDb, p.tenantId, (tx) =>
      tx.select().from(invitations).where(eq(invitations.id, inv.invitationId)),
    );
    expect(rows[0]!.acceptedAt).toBeNull();
    expect(await acceptInvitation(t.appDb, { token: inv.token, name: "W", password: STRONG })).toEqual({ ok: true });
  });

  it("existing user: membership attached, password and name untouched, no password needed", async () => {
    const p = await provision(t);
    const hash = await hashPassword("original password 123");
    const userId = await mkUser(t, "existing", { passwordHash: hash, name: "Original Name" });
    const [u0] = await t.migratorDb.select().from(users).where(eq(users.id, userId));
    const inv = await invite(p, { email: u0!.email });
    const r = await acceptInvitation(t.appDb, { token: inv.token, name: "Hacker", password: STRONG });
    expect(r).toEqual({ ok: true });
    const [u1] = await t.migratorDb.select().from(users).where(eq(users.id, userId));
    expect(u1!.passwordHash).toBe(hash);
    expect(u1!.name).toBe("Original Name");
    await asTenant(t.migratorDb, p.tenantId, async (tx) => {
      const ms = await tx.select().from(memberships).where(eq(memberships.userId, userId));
      expect(ms).toHaveLength(1);
      expect(ms[0]!.status).toBe("active");
    });
    // And without password at all.
    const userId2 = await mkUser(t, "existing2");
    const [u2] = await t.migratorDb.select().from(users).where(eq(users.id, userId2));
    const inv2 = await invite(p, { email: u2!.email });
    expect(await acceptInvitation(t.appDb, { token: inv2.token })).toEqual({ ok: true });
  });

  it("accept for a user who already has a membership fails without consuming the token", async () => {
    const p = await provision(t);
    const m = await addMember(t, p.tenantId, ["employee"]);
    const [u] = await t.migratorDb.select().from(users).where(eq(users.id, m.userId));
    // Inserted directly: the service would refuse with ALREADY_MEMBER.
    const { token, hash } = (await import("@/modules/core/auth/tokens")).generateToken();
    const invId = (await import("@/lib/ids")).newId();
    await asTenant(t.migratorDb, p.tenantId, (tx) =>
      tx.insert(invitations).values({
        id: invId, tenantId: p.tenantId, email: u!.email, roleIds: [], tokenHash: hash,
        expiresAt: new Date(Date.now() + DAY), invitedBy: p.ownerUserId,
      }),
    );
    const r = await acceptInvitation(t.appDb, { token: `${p.tenantId}.${token}` });
    expect(r).toEqual({ ok: false });
    const [row] = await asTenant(t.migratorDb, p.tenantId, (tx) =>
      tx.select().from(invitations).where(eq(invitations.id, invId)),
    );
    expect(row!.acceptedAt).toBeNull();
  });

  it("refuses an email that is already an active member (ALREADY_MEMBER)", async () => {
    const p = await provision(t);
    const m = await addMember(t, p.tenantId, ["employee"]);
    const [u] = await t.migratorDb.select().from(users).where(eq(users.id, m.userId));
    const roleId = await roleIdByKey(t, p.tenantId, "employee");
    const err = await rejection(inviteUser(p.ownerCtx, createMemoryMailer(), { email: u!.email, roleIds: [roleId] }, t.appDb));
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).code).toBe("ALREADY_MEMBER");
  });

  it("enforces plan max_users over active members + pending invitations", async () => {
    const p = await provision(t);
    await t.migratorDb.update(plans).set({ maxUsers: 3 }).where(eq(plans.code, "starter"));
    try {
      const a = await invite(p); // 1 member + 1 pending
      await invite(p); // 1 + 2
      const err = await rejection(invite(p)); // would be 4th
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as ConflictError).code).toBe("PLAN_LIMIT");
      // Re-inviting a pending email replaces its invitation, so it does not count twice.
      await invite(p, { email: a.email });
      // Unlimited plan.
      await t.migratorDb.update(plans).set({ maxUsers: null }).where(eq(plans.code, "starter"));
      await invite(p);
    } finally {
      await t.migratorDb.update(plans).set({ maxUsers: 5 }).where(eq(plans.code, "starter"));
    }
  });

  it("validates roles belong to this tenant and the owner role is guarded", async () => {
    const p = await provision(t);
    const other = await provision(t, "Other Co");
    const foreign = await roleIdByKey(t, other.tenantId, "employee");
    const e1 = await rejection(
      inviteUser(p.ownerCtx, createMemoryMailer(), { email: "x1@x.test", roleIds: [foreign] }, t.appDb),
    );
    expect(e1).toBeInstanceOf(ValidationError);
    const e2 = await rejection(
      inviteUser(p.ownerCtx, createMemoryMailer(), { email: "x1@x.test", roleIds: [] }, t.appDb),
    );
    expect(e2).toBeInstanceOf(ValidationError);
    const e3 = await rejection(
      inviteUser(p.ownerCtx, createMemoryMailer(), { email: "not-an-email", roleIds: [await roleIdByKey(t, p.tenantId, "employee")] }, t.appDb),
    );
    expect(e3).toBeInstanceOf(ValidationError);
    // A caller who can invite but not manage roles cannot hand out Owner.
    const inviter = ctxFor({ tenantId: p.tenantId, userId: p.ownerUserId, membershipId: p.ownerMembershipId }, ["core.user.invite"]);
    const ownerRole = await roleIdByKey(t, p.tenantId, "owner");
    const e4 = await rejection(inviteUser(inviter, createMemoryMailer(), { email: "x2@x.test", roleIds: [ownerRole] }, t.appDb));
    expect(e4).toBeInstanceOf(ForbiddenError);
    // ...but can invite ordinary roles.
    const empRole = await roleIdByKey(t, p.tenantId, "employee");
    await expect(inviteUser(inviter, createMemoryMailer(), { email: "x2@x.test", roleIds: [empRole] }, t.appDb)).resolves.toHaveProperty("invitationId");
  });

  it("requires core.user.invite and core.user.read for listing", async () => {
    const p = await provision(t);
    const none = ctxFor({ tenantId: p.tenantId, userId: p.ownerUserId, membershipId: p.ownerMembershipId }, ["core.dashboard.read"]);
    const roleId = await roleIdByKey(t, p.tenantId, "employee");
    expect(await rejection(inviteUser(none, createMemoryMailer(), { email: "q@x.test", roleIds: [roleId] }, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(listMembers(none, { page: 1, pageSize: 10 }, t.appDb))).toBeInstanceOf(ForbiddenError);
  });
});

describe("listMembers", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase();
    await seedCatalogs(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("paginates with a stable order, caps pageSize, returns roles and total", async () => {
    const p = await provision(t);
    for (let i = 0; i < 6; i++) await addMember(t, p.tenantId, ["employee", "hr_officer"], "active", { name: `Person ${i}` });
    const p1 = await listMembers(p.ownerCtx, { page: 1, pageSize: 4 }, t.appDb);
    const p2 = await listMembers(p.ownerCtx, { page: 2, pageSize: 4 }, t.appDb);
    expect(p1.total).toBe(7);
    expect(p1.rows).toHaveLength(4);
    expect(p2.rows).toHaveLength(3);
    const ids = [...p1.rows, ...p2.rows].map((r) => r.membershipId);
    expect(new Set(ids).size).toBe(7);
    const emp = p1.rows.find((r) => r.roles.length === 2)!;
    expect(emp.roles.map((r) => r.name).sort()).toEqual(["Employee", "HR Officer"]);
    expect(Object.keys(emp).sort()).toEqual(
      ["createdAt", "email", "membershipId", "name", "roles", "status", "userId"].sort(),
    );
    const big = await listMembers(p.ownerCtx, { page: 1, pageSize: 100000 }, t.appDb);
    expect(big.rows).toHaveLength(7);
    // Clamping: page < 1 -> 1; pageSize > 100 behaves as 100 (checked with 101+ members below).
    expect((await listMembers(p.ownerCtx, { page: -3, pageSize: 4 }, t.appDb)).rows).toHaveLength(4);
  });

  it("caps pageSize at 100", async () => {
    const p = await provision(t, "Big Co");
    await t.migratorDb.execute(sql`select 1`);
    for (let i = 0; i < 101; i++) await addMember(t, p.tenantId, ["employee"]);
    const r = await listMembers(p.ownerCtx, { page: 1, pageSize: 1000 }, t.appDb);
    expect(r.rows).toHaveLength(100);
    expect(r.total).toBe(102);
  }, 120_000);

  it("search is case-insensitive, treats % and _ literally, and never crosses tenants", async () => {
    const p = await provision(t, "Search Co");
    const q = await provision(t, "Other Search Co");
    await addMember(t, p.tenantId, ["employee"], "active", { name: "100% Legit", email: "pct@x.test" });
    await addMember(t, p.tenantId, ["employee"], "active", { name: "Alice_Smith", email: "alice@x.test" });
    await addMember(t, p.tenantId, ["employee"], "active", { name: "AliceXSmith", email: "alicex@x.test" });
    await addMember(t, q.tenantId, ["employee"], "active", { name: "Alice Foreign", email: "alice-foreign@x.test" });
    const search = async (s: string) => (await listMembers(p.ownerCtx, { page: 1, pageSize: 50, search: s }, t.appDb)).rows.map((r) => r.name);
    expect(await search("%")).toEqual(["100% Legit"]);
    expect(await search("_")).toEqual(["Alice_Smith"]);
    expect((await search("ALICE")).sort()).toEqual(["AliceXSmith", "Alice_Smith"]);
    expect(await search("PCT@X")).toEqual(["100% Legit"]);
    expect(await search("Foreign")).toEqual([]);
    const total = (await listMembers(p.ownerCtx, { page: 1, pageSize: 50, search: "alice" }, t.appDb)).total;
    expect(total).toBe(2);
  });

  it("scope 'own' only sees the caller's own membership", async () => {
    const p = await provision(t, "Scoped Co");
    await addMember(t, p.tenantId, ["employee"]);
    const ctx = ctxFor({ tenantId: p.tenantId, userId: p.ownerUserId, membershipId: p.ownerMembershipId }, ["core.user.read"], "own");
    const r = await listMembers(ctx, { page: 1, pageSize: 50 }, t.appDb);
    expect(r.rows.map((x) => x.membershipId)).toEqual([p.ownerMembershipId]);
    expect(r.total).toBe(1);
  });
});
