import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { auditLogs, memberships } from "@/modules/core/db/schema";
import { createMemoryMailer } from "@/modules/core/auth/mailer";
import { flushPendingMail } from "@/modules/core/auth/mailDispatch";
import { defaultContextCache } from "@/modules/core/tenancy/contextCache";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import { acceptInvitation } from "@/modules/core/users/service/invitations";
import { employees } from "@/modules/hrm/db/schema";
import { getEmployee } from "@/modules/hrm/service/employees";
import {
  getEmployeeLoginState,
  inviteEmployeeLogin,
  linkEmployeeLogin,
  unlinkEmployeeLogin,
} from "@/modules/hrm/service/loginLink";
import { ctxFor as realCtxFor } from "./helpers/ctx";
import { ctxWithHrm, mkEmployee } from "./helpers/hrmFixtures";
import { ALL_CODES, addMember, auditRows, provision, roleIdByKey } from "./helpers/membersFixture";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";

const U = "hrm.employee.update";
const ADMIN = ALL_CODES;
const STRONG = "purple monkey dishwasher";
const tokenOf = (text: string) => new URL(/https?:\/\/\S+/.exec(text)![0]).searchParams.get("token")!;

describe("hrm employee login link", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 8 });
    await seedCatalogs(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  const employeeOf = (tenantId: string, membershipId: string) =>
    asTenant(t.migratorDb, tenantId, async (tx) => (await tx.select().from(memberships).where(eq(memberships.id, membershipId)))[0]!.employeeId);
  const hrmAudit = (tenantId: string) =>
    asTenant(t.migratorDb, tenantId, async (tx) =>
      (await tx.select().from(auditLogs)).filter((a) => a.action.startsWith("employee.login_")),
    );
  const setup = async () => {
    const p = await provision(t, `Biz ${newId()}`);
    const admin = await ctxWithHrm(t, p.tenantId, ADMIN);
    return { p, admin, tenantId: p.tenantId };
  };

  it("links and unlinks; ctx.employeeId follows through the real context path", async () => {
    const { admin, tenantId } = await setup();
    const m = await addMember(t, tenantId, ["employee"]);
    const emp = await mkEmployee(t, tenantId, { nic: "199012345678", dob: "1990-05-05" });
    expect((await realCtxFor(t, m.userId, tenantId, defaultContextCache)).employeeId).toBeUndefined();

    await linkEmployeeLogin(admin, emp, m.membershipId, t.appDb);
    expect(await employeeOf(tenantId, m.membershipId)).toBe(emp);
    const own = await realCtxFor(t, m.userId, tenantId, defaultContextCache);
    expect(own.employeeId).toBe(emp);
    expect(own.permissions.get("hrm.employee.read")).toBe("own");
    // own scope: the employee's own record with sensitive fields visible
    const detail = await getEmployee(own, emp, t.appDb);
    expect(detail).toMatchObject({ id: emp, sensitiveHidden: false, nic: "199012345678", dob: "1990-05-05" });
    expect(detail.linkedMembershipId).toBe(m.membershipId);

    const state = await getEmployeeLoginState(admin, emp, t.appDb);
    expect(state.linked).toMatchObject({ membershipId: m.membershipId, status: "active" });
    expect(state.linkable).toEqual([]);

    await unlinkEmployeeLogin(admin, emp, t.appDb);
    expect(await employeeOf(tenantId, m.membershipId)).toBeNull();
    expect((await realCtxFor(t, m.userId, tenantId, defaultContextCache)).employeeId).toBeUndefined();
    // unlinking again is a no-op
    await unlinkEmployeeLogin(admin, emp, t.appDb);

    // audit comes from core only (atomic); hrm writes no duplicate rows
    expect(await hrmAudit(tenantId)).toHaveLength(0);
    expect(await auditRows(t, tenantId, "membership.employee_linked")).toHaveLength(1);
    expect(await auditRows(t, tenantId, "membership.employee_unlinked")).toHaveLength(1);
  });

  it("linkable lists only active, unlinked logins and only to core.user.read holders", async () => {
    const { admin, tenantId } = await setup();
    const free = await addMember(t, tenantId, ["employee"]);
    const off = await addMember(t, tenantId, ["employee"], "disabled");
    const taken = await addMember(t, tenantId, ["employee"]);
    await linkEmployeeLogin(admin, await mkEmployee(t, tenantId), taken.membershipId, t.appDb);
    const emp = await mkEmployee(t, tenantId);
    const state = await getEmployeeLoginState(admin, emp, t.appDb);
    expect(state.linked).toBeNull();
    const ids = state.linkable.map((l) => l.membershipId);
    expect(ids).toContain(free.membershipId);
    expect(ids).not.toContain(off.membershipId);
    expect(ids).not.toContain(taken.membershipId);
    expect(ids).not.toContain(admin.membershipId);
    expect(Object.keys(state.linkable[0]!).sort()).toEqual(["email", "membershipId", "name"]);
    const noRead = await ctxWithHrm(t, tenantId, [U, "core.user.manage"]);
    expect((await getEmployeeLoginState(noRead, emp, t.appDb)).linkable).toEqual([]);
  });

  it("own membership link/unlink is SELF_LINK_CHANGE", async () => {
    const { admin, tenantId } = await setup();
    const emp = await mkEmployee(t, tenantId);
    const err = await rejection(linkEmployeeLogin(admin, emp, admin.membershipId, t.appDb));
    expect((err as ConflictError).code).toBe("SELF_LINK_CHANGE");
    // own membership linked out-of-band: unlinking it through the service is refused too
    await asTenant(t.migratorDb, tenantId, (tx) => tx.update(memberships).set({ employeeId: emp }).where(eq(memberships.id, admin.membershipId)));
    const err2 = await rejection(unlinkEmployeeLogin(admin, emp, t.appDb));
    expect((err2 as ConflictError).code).toBe("SELF_LINK_CHANGE");
    expect(await employeeOf(tenantId, admin.membershipId)).toBe(emp);
  });

  it("needs both hrm.employee.update and core.user.manage", async () => {
    const { tenantId } = await setup();
    const m = await addMember(t, tenantId, ["employee"]);
    const emp = await mkEmployee(t, tenantId);
    const hrmOnly = await ctxWithHrm(t, tenantId, [U]);
    expect(await rejection(linkEmployeeLogin(hrmOnly, emp, m.membershipId, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(unlinkEmployeeLogin(hrmOnly, emp, t.appDb))).toBeInstanceOf(ForbiddenError);
    const coreOnly = await ctxWithHrm(t, tenantId, ["core.user.manage", "core.user.invite"]);
    expect(await rejection(linkEmployeeLogin(coreOnly, emp, m.membershipId, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(inviteEmployeeLogin(coreOnly, emp, { email: "a@example.com", roleIds: [] }, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(getEmployeeLoginState(coreOnly, emp, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(await employeeOf(tenantId, m.membershipId)).toBeNull();
  });

  it("an employee outside the caller's scope is NotFound", async () => {
    const { tenantId } = await setup();
    const m = await addMember(t, tenantId, ["employee"]);
    const mine = await mkEmployee(t, tenantId);
    const other = await mkEmployee(t, tenantId);
    const scoped = await ctxWithHrm(t, tenantId, { [U]: "own", "hrm.employee.sensitive.read": "all", "core.user.manage": "all", "core.user.invite": "all", "core.user.read": "all" }, { employeeId: mine });
    expect(await rejection(linkEmployeeLogin(scoped, other, m.membershipId, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(unlinkEmployeeLogin(scoped, other, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(getEmployeeLoginState(scoped, other, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(inviteEmployeeLogin(scoped, other, { email: "b@example.com", roleIds: [] }, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(linkEmployeeLogin(scoped, "not-a-uuid", m.membershipId, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await employeeOf(tenantId, m.membershipId)).toBeNull();
  });

  it("an employee id from another tenant or a nonexistent id is NotFound (never a raw FK error)", async () => {
    const { admin, tenantId } = await setup();
    const other = await provision(t, `Other ${newId()}`);
    const foreign = await mkEmployee(t, other.tenantId);
    const m = await addMember(t, tenantId, ["employee"]);
    const roleIds = [await roleIdByKey(t, tenantId, "employee")];
    for (const id of [foreign, newId()]) {
      expect(await rejection(linkEmployeeLogin(admin, id, m.membershipId, t.appDb))).toBeInstanceOf(NotFoundError);
      expect(await rejection(inviteEmployeeLogin(admin, id, { email: "ghost@example.com", roleIds }, t.appDb, createMemoryMailer()))).toBeInstanceOf(NotFoundError);
    }
    expect(await employeeOf(tenantId, m.membershipId)).toBeNull();
  });

  it("a membership of another tenant is NotFound", async () => {
    const { admin, tenantId } = await setup();
    const other = await provision(t, `Other ${newId()}`);
    const foreign = await addMember(t, other.tenantId, ["employee"]);
    const emp = await mkEmployee(t, tenantId);
    expect(await rejection(linkEmployeeLogin(admin, emp, foreign.membershipId, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await employeeOf(other.tenantId, foreign.membershipId)).toBeNull();
  });

  it("one employee cannot get two logins; one login cannot serve two employees", async () => {
    const { admin, tenantId } = await setup();
    const m1 = await addMember(t, tenantId, ["employee"]);
    const m2 = await addMember(t, tenantId, ["employee"]);
    const e1 = await mkEmployee(t, tenantId);
    const e2 = await mkEmployee(t, tenantId);
    await linkEmployeeLogin(admin, e1, m1.membershipId, t.appDb);
    await linkEmployeeLogin(admin, e1, m1.membershipId, t.appDb); // same pair again: no-op
    const dup = await rejection(linkEmployeeLogin(admin, e1, m2.membershipId, t.appDb));
    expect((dup as ConflictError).code).toBe("EMPLOYEE_ALREADY_LINKED");
    const twice = await rejection(linkEmployeeLogin(admin, e2, m1.membershipId, t.appDb));
    expect((twice as ConflictError).code).toBe("LOGIN_ALREADY_LINKED");
    expect(await employeeOf(tenantId, m1.membershipId)).toBe(e1);
    expect(await employeeOf(tenantId, m2.membershipId)).toBeNull();
    expect(await auditRows(t, tenantId, "membership.employee_linked")).toHaveLength(1);
  });

  it("exited employees cannot be linked or invited, but their login can be unlinked", async () => {
    const { admin, tenantId } = await setup();
    const m = await addMember(t, tenantId, ["employee"]);
    const roleIds = [await roleIdByKey(t, tenantId, "employee")];
    const emp = await mkEmployee(t, tenantId);
    await linkEmployeeLogin(admin, emp, m.membershipId, t.appDb);
    await asTenant(t.migratorDb, tenantId, (tx) => tx.update(employees).set({ status: "resigned", leftOn: "2026-02-01" }).where(eq(employees.id, emp)));
    await unlinkEmployeeLogin(admin, emp, t.appDb);
    expect(await employeeOf(tenantId, m.membershipId)).toBeNull();
    for (const p of [
      linkEmployeeLogin(admin, emp, m.membershipId, t.appDb),
      inviteEmployeeLogin(admin, emp, { email: "gone@example.com", roleIds }, t.appDb, createMemoryMailer()),
    ]) {
      expect(((await rejection(p)) as ConflictError).code).toBe("EMPLOYEE_EXITED");
    }
  });

  it("invite with employeeId then accept links; invite for an already linked employee is refused", async () => {
    const { p, tenantId } = await setup();
    // a real Owner (acceptance re-checks the inviter's live grants), hrm enabled
    const admin = { ...p.ownerCtx, enabledModules: new Set(["core", "hrm"]) };
    const roleIds = [await roleIdByKey(t, tenantId, "employee")];
    const emp = await mkEmployee(t, tenantId);
    const mailer = createMemoryMailer();
    const email = `invitee-${newId()}@example.com`;
    await inviteEmployeeLogin(admin, emp, { email, roleIds }, t.appDb, mailer);
    await flushPendingMail();
    const token = tokenOf(mailer.outbox[mailer.outbox.length - 1]!.text);
    expect((await acceptInvitation(t.appDb, { token, name: "New Person", password: STRONG })).ok).toBe(true);
    const state = await getEmployeeLoginState(admin, emp, t.appDb);
    expect(state.linked).toMatchObject({ email, status: "active" });

    const again = await rejection(inviteEmployeeLogin(admin, emp, { email: "second@example.com", roleIds }, t.appDb, mailer));
    expect((again as ConflictError).code).toBe("EMPLOYEE_ALREADY_LINKED");
    expect(await hrmAudit(tenantId)).toHaveLength(0);
    expect(await auditRows(t, tenantId, "invitation.sent")).toHaveLength(1);
  });

  it("concurrent links of two logins to one employee: exactly one wins", async () => {
    const { admin, tenantId } = await setup();
    const m1 = await addMember(t, tenantId, ["employee"]);
    const m2 = await addMember(t, tenantId, ["employee"]);
    const emp = await mkEmployee(t, tenantId);
    const res = await Promise.allSettled([
      linkEmployeeLogin(admin, emp, m1.membershipId, t.appDb),
      linkEmployeeLogin(admin, emp, m2.membershipId, t.appDb),
    ]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = res.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((rejected.reason as ConflictError).code).toBe("EMPLOYEE_ALREADY_LINKED");
  });

  it("link and invite also need hrm.employee.sensitive.read (unlink does not)", async () => {
    const { tenantId } = await setup();
    const m = await addMember(t, tenantId, ["employee"]);
    const roleIds = [await roleIdByKey(t, tenantId, "employee")];
    const emp = await mkEmployee(t, tenantId);
    const base = ALL_CODES.filter((c) => c !== "hrm.employee.sensitive.read");
    const clerk = await ctxWithHrm(t, tenantId, base);
    expect(await rejection(linkEmployeeLogin(clerk, emp, m.membershipId, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(inviteEmployeeLogin(clerk, emp, { email: "c@example.com", roleIds }, t.appDb, createMemoryMailer()))).toBeInstanceOf(ForbiddenError);
    expect(await employeeOf(tenantId, m.membershipId)).toBeNull();
    const full = await ctxWithHrm(t, tenantId, ALL_CODES);
    await linkEmployeeLogin(full, emp, m.membershipId, t.appDb);
    await unlinkEmployeeLogin(clerk, emp, t.appDb);
    expect(await employeeOf(tenantId, m.membershipId)).toBeNull();
  });

  it("the linked email is hidden without core.user.read; a non-active login cannot be linked", async () => {
    const { admin, tenantId } = await setup();
    const m = await addMember(t, tenantId, ["employee"]);
    const off = await addMember(t, tenantId, ["employee"], "disabled");
    const emp = await mkEmployee(t, tenantId);
    const err = await rejection(linkEmployeeLogin(admin, emp, off.membershipId, t.appDb));
    expect((err as ConflictError).code).toBe("LOGIN_NOT_ACTIVE");
    await linkEmployeeLogin(admin, emp, m.membershipId, t.appDb);
    const noRead = await ctxWithHrm(t, tenantId, [U]);
    const s = await getEmployeeLoginState(noRead, emp, t.appDb);
    expect(s.linked).toEqual({ membershipId: m.membershipId, email: null, status: "active" });
    expect((await getEmployeeLoginState(admin, emp, t.appDb)).linked!.email).toContain("@");
  });
});
