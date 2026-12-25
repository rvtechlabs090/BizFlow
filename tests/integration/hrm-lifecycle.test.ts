import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { auditLogs, invitations, membershipRoles, memberships, outboxEvents, rolePermissions, roles } from "@/modules/core/db/schema";
import { defaultContextCache } from "@/modules/core/tenancy/contextCache";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import { departments, employees, lifecycleCases } from "@/modules/hrm/db/schema";
import { addEmergencyContact, createEmployee, listEmploymentHistory, updateEmployee } from "@/modules/hrm/service/employees";
import {
  cancelLifecycleCase,
  completeLifecycleCase,
  confirmProbation,
  listLifecycleCases,
  startLifecycleCase,
  toggleChecklistItem,
} from "@/modules/hrm/service/lifecycle";
import { updateDepartment } from "@/modules/hrm/service/departments";
import { createMemoryMailer } from "@/modules/core/auth/mailer";
import { flushPendingMail } from "@/modules/core/auth/mailDispatch";
import { acceptInvitation, inviteUser } from "@/modules/core/users/service/invitations";
import { ctxFor } from "./helpers/ctx";
import { mkUser, provision, roleIdByKey } from "./helpers/membersFixture";
import { ctxWithHrm, mkDepartment, mkEmployee } from "./helpers/hrmFixtures";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";

const LR = "hrm.lifecycle.read";
const LM = "hrm.lifecycle.manage";
const ALL = [LR, LM, "hrm.employee.read", "hrm.employee.create"];
const today = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Colombo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

describe("hrm lifecycle service", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 8 });
    await seedCatalogs(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  const newTenant = async () => (await provision(t, `Biz ${newId()}`)).tenantId;
  const emp = (tenantId: string, over: Partial<typeof employees.$inferInsert> = {}) => mkEmployee(t, tenantId, over);
  const row = (tenantId: string, id: string) =>
    asTenant(t.migratorDb, tenantId, async (tx) => (await tx.select().from(employees).where(eq(employees.id, id)))[0]!);
  const events = (tenantId: string, type: string) =>
    asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(outboxEvents).where(eq(outboxEvents.type, type)));
  const audits = (tenantId: string, action: string) =>
    asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(auditLogs).where(eq(auditLogs.action, action)));
  const resign = (over: Record<string, unknown> = {}) => ({ type: "resignation", noticeDate: "2026-02-01", lastWorkingDay: "2026-03-01", reason: "Moving", ...over });
  const doAll = async (ctx: Awaited<ReturnType<typeof ctxWithHrm>>, c: { id: string; checklist: { key: string }[] }) => {
    for (const i of c.checklist) await toggleChecklistItem(ctx, c.id, i.key, true, t.appDb);
  };

  it("requires module and permission", async () => {
    const tenantId = await newTenant();
    const id = await emp(tenantId);
    const readOnly = await ctxWithHrm(t, tenantId, [LR]);
    expect(await rejection(startLifecycleCase(readOnly, id, resign(), t.appDb))).toBeInstanceOf(ForbiddenError);
    const noModule = { ...(await ctxWithHrm(t, tenantId, ALL)), enabledModules: new Set(["core"]) };
    expect(await rejection(listLifecycleCases(noModule, id, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(await listLifecycleCases(readOnly, id, t.appDb)).toEqual([]);
  });

  it("resignation: start -> on_notice -> complete -> resigned with history, event and audit", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const id = await emp(tenantId);
    const membershipId = (await ctxWithHrm(t, tenantId, [])).membershipId!;
    await asTenant(t.migratorDb, tenantId, (tx) => tx.update(memberships).set({ employeeId: id }).where(eq(memberships.id, membershipId)));

    const c = await startLifecycleCase(ctx, id, resign(), t.appDb);
    expect(c.status).toBe("open");
    expect(c.checklist.map((i) => i.key)).toEqual(["letter_received", "handover", "equipment_returned", "final_settlement_reviewed"]);
    expect((await row(tenantId, id)).status).toBe("on_notice");

    await completeLifecycleCase(ctx, c.id, {}, t.appDb);
    const after = await row(tenantId, id);
    expect(after).toMatchObject({ status: "resigned", leftOn: "2026-03-01" });
    const hist = await listEmploymentHistory(ctx, id, t.appDb);
    expect(hist[0]).toMatchObject({ changeType: "exit", effectiveOn: "2026-03-01" });
    const ev = await events(tenantId, "EmployeeExited");
    expect(ev).toHaveLength(1);
    expect(ev[0]!.payload).toEqual({ employeeId: id, leftOn: "2026-03-01", status: "resigned", membershipId });
    expect(await audits(tenantId, "employee.exited")).toHaveLength(1);
    const [done] = await listLifecycleCases(ctx, id, t.appDb);
    expect(done).toMatchObject({ status: "completed", exitStatus: "resigned" });
    expect(done!.completedAt).toBeTruthy();
  });

  it("exit event has a null membershipId when no login is linked; retirement via exitStatus", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const id = await emp(tenantId);
    const c = await startLifecycleCase(ctx, id, resign(), t.appDb);
    await completeLifecycleCase(ctx, c.id, { exitStatus: "retired" }, t.appDb);
    expect((await row(tenantId, id)).status).toBe("retired");
    expect((await events(tenantId, "EmployeeExited"))[0]!.payload).toMatchObject({ status: "retired", membershipId: null });
  });

  it("rejects an invalid exitStatus and exitStatus on a termination", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const a = await emp(tenantId);
    const r = await startLifecycleCase(ctx, a, resign(), t.appDb);
    expect(await rejection(completeLifecycleCase(ctx, r.id, { exitStatus: "terminated" }, t.appDb))).toBeInstanceOf(ValidationError);
    const b = await emp(tenantId);
    const tc = await startLifecycleCase(ctx, b, { type: "termination", lastWorkingDay: "2026-03-01" }, t.appDb);
    expect(await rejection(completeLifecycleCase(ctx, tc.id, { exitStatus: "retired" }, t.appDb))).toBeInstanceOf(ValidationError);
    expect((await row(tenantId, a)).status).toBe("on_notice");
  });

  it("cancellation restores active", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const id = await emp(tenantId);
    const c = await startLifecycleCase(ctx, id, resign(), t.appDb);
    await cancelLifecycleCase(ctx, c.id, t.appDb);
    expect((await row(tenantId, id)).status).toBe("active");
    expect(await rejection(cancelLifecycleCase(ctx, c.id, t.appDb))).toBeInstanceOf(ConflictError);
    // a new case can be started again
    await expect(startLifecycleCase(ctx, id, resign(), t.appDb)).resolves.toBeTruthy();
  });

  it("with two open exit cases, cancelling one keeps on_notice; completing one cancels the other", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const id = await emp(tenantId);
    const r = await startLifecycleCase(ctx, id, resign(), t.appDb);
    const tm = await startLifecycleCase(ctx, id, { type: "termination", lastWorkingDay: "2026-03-05" }, t.appDb);
    await cancelLifecycleCase(ctx, r.id, t.appDb);
    expect((await row(tenantId, id)).status).toBe("on_notice");
    const r2 = await startLifecycleCase(ctx, id, resign(), t.appDb);
    await completeLifecycleCase(ctx, tm.id, {}, t.appDb);
    expect((await row(tenantId, id)).status).toBe("terminated");
    const cases = await listLifecycleCases(ctx, id, t.appDb);
    expect(cases.find((c) => c.id === r2.id)!.status).toBe("cancelled");
  });

  it("termination path", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const id = await emp(tenantId);
    const c = await startLifecycleCase(ctx, id, { type: "termination", lastWorkingDay: "2026-04-01", reason: "Conduct" }, t.appDb);
    expect(c.checklist.map((i) => i.key)).toEqual(["notice_served", "equipment_returned", "final_settlement_reviewed"]);
    await completeLifecycleCase(ctx, c.id, { note: "Final" }, t.appDb);
    expect(await row(tenantId, id)).toMatchObject({ status: "terminated", leftOn: "2026-04-01" });
    expect((await events(tenantId, "EmployeeExited"))[0]!.payload).toMatchObject({ status: "terminated" });
  });

  it("rejects a duplicate open case of the same type", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const id = await emp(tenantId);
    await startLifecycleCase(ctx, id, { type: "onboarding" }, t.appDb);
    const err = await rejection(startLifecycleCase(ctx, id, { type: "onboarding" }, t.appDb));
    expect((err as ConflictError).code).toBe("CASE_ALREADY_OPEN");
  });

  it("rejects a last working day before joining or an invalid exit input", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const id = await emp(tenantId, { joinedOn: "2026-02-10" });
    expect(await rejection(startLifecycleCase(ctx, id, { type: "resignation", lastWorkingDay: "2026-02-09" }, t.appDb))).toBeInstanceOf(ValidationError);
    expect(await rejection(startLifecycleCase(ctx, id, { type: "resignation" }, t.appDb))).toBeInstanceOf(ValidationError);
    expect((await row(tenantId, id)).status).toBe("active");
  });

  it("onboarding completes only when every item is done; toggles are audited", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const id = await emp(tenantId);
    const c = await startLifecycleCase(ctx, id, { type: "onboarding" }, t.appDb);
    const one = await toggleChecklistItem(ctx, c.id, "contract_signed", true, t.appDb);
    expect(one.checklist[0]).toMatchObject({ done: true, doneBy: ctx.userId });
    expect(one.checklist[0]!.doneAt).toBeTruthy();
    expect(await audits(tenantId, "lifecycle.checklist_toggled")).toHaveLength(1);
    const err = await rejection(completeLifecycleCase(ctx, c.id, {}, t.appDb));
    expect((err as ConflictError).code).toBe("CHECKLIST_INCOMPLETE");
    expect(await rejection(toggleChecklistItem(ctx, c.id, "nope", true, t.appDb))).toBeInstanceOf(ValidationError);
    const undone = await toggleChecklistItem(ctx, c.id, "contract_signed", false, t.appDb);
    expect(undone.checklist[0]).toMatchObject({ done: false, doneAt: null, doneBy: null });
    await doAll(ctx, c);
    await completeLifecycleCase(ctx, c.id, {}, t.appDb);
    expect((await listLifecycleCases(ctx, id, t.appDb))[0]!.status).toBe("completed");
    expect((await row(tenantId, id)).status).toBe("active");
    expect(await rejection(toggleChecklistItem(ctx, c.id, "contract_signed", true, t.appDb))).toBeInstanceOf(ConflictError);
  });

  it("confirms probation, and rejects other types and bad dates", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const p = await emp(tenantId, { employmentType: "probation", joinedOn: "2026-01-10" });
    expect(await rejection(confirmProbation(ctx, p, { confirmedOn: "2026-01-09" }, t.appDb))).toBeInstanceOf(ValidationError);
    const future = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    expect(await rejection(confirmProbation(ctx, p, { confirmedOn: future }, t.appDb))).toBeInstanceOf(ValidationError);
    await confirmProbation(ctx, p, { confirmedOn: "2026-02-01" }, t.appDb);
    expect(await row(tenantId, p)).toMatchObject({ employmentType: "permanent", confirmedOn: "2026-02-01" });
    expect((await listEmploymentHistory(ctx, p, t.appDb))[0]).toMatchObject({ changeType: "confirmation", effectiveOn: "2026-02-01" });
    expect(await audits(tenantId, "employee.confirmed")).toHaveLength(1);
    const err = await rejection(confirmProbation(ctx, p, { confirmedOn: today() }, t.appDb));
    expect((err as ConflictError).code).toBe("NOT_ON_PROBATION");
  });

  it("scopes by department; read-only holders cannot manage; others are 404", async () => {
    const tenantId = await newTenant();
    const deptA = await mkDepartment(t, tenantId);
    const deptB = await mkDepartment(t, tenantId);
    const inA = await emp(tenantId, { departmentId: deptA });
    const inB = await emp(tenantId, { departmentId: deptB });
    const mgr = await ctxWithHrm(t, tenantId, { [LM]: "department", [LR]: "department" }, { departmentIds: [deptA] });
    await expect(startLifecycleCase(mgr, inA, { type: "onboarding" }, t.appDb)).resolves.toBeTruthy();
    expect(await rejection(startLifecycleCase(mgr, inB, { type: "onboarding" }, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(listLifecycleCases(mgr, inB, t.appDb))).toBeInstanceOf(NotFoundError);
    const readerOnly = await ctxWithHrm(t, tenantId, { [LR]: "department" }, { departmentIds: [deptA] });
    expect(await rejection(startLifecycleCase(readerOnly, inA, { type: "onboarding" }, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(await listLifecycleCases(readerOnly, inA, t.appDb)).toHaveLength(1);
    // case of an out-of-scope employee is 404 for toggle/complete/cancel
    const full = await ctxWithHrm(t, tenantId, ALL);
    const cb = await startLifecycleCase(full, inB, { type: "onboarding" }, t.appDb);
    expect(await rejection(toggleChecklistItem(mgr, cb.id, "contract_signed", true, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(cancelLifecycleCase(mgr, cb.id, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(completeLifecycleCase(mgr, cb.id, {}, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(listLifecycleCases(full, "nope", t.appDb))).toBeInstanceOf(NotFoundError);
  });

  it("another tenant's employee or case is 404", async () => {
    const a = await newTenant();
    const b = await newTenant();
    const ctxA = await ctxWithHrm(t, a, ALL);
    const ctxB = await ctxWithHrm(t, b, ALL);
    const idA = await emp(a);
    const c = await startLifecycleCase(ctxA, idA, { type: "onboarding" }, t.appDb);
    expect(await rejection(startLifecycleCase(ctxB, idA, { type: "onboarding" }, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(cancelLifecycleCase(ctxB, c.id, t.appDb))).toBeInstanceOf(NotFoundError);
  });

  it("an exited employee cannot start new cases or be confirmed", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const id = await emp(tenantId, { employmentType: "probation" });
    const c = await startLifecycleCase(ctx, id, resign(), t.appDb);
    await completeLifecycleCase(ctx, c.id, {}, t.appDb);
    for (const p of [startLifecycleCase(ctx, id, { type: "onboarding" }, t.appDb), confirmProbation(ctx, id, { confirmedOn: today() }, t.appDb)]) {
      expect(((await rejection(p)) as ConflictError).code).toBe("EMPLOYEE_EXITED");
    }
  });

  it("exiting clears the head of departments the employee headed, audited, subordinates untouched", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const head = await emp(tenantId);
    const sub = await emp(tenantId, { managerEmployeeId: head });
    const d1 = await mkDepartment(t, tenantId, { headEmployeeId: head });
    const d2 = await mkDepartment(t, tenantId, { headEmployeeId: head });
    const other = await mkDepartment(t, tenantId);
    const c = await startLifecycleCase(ctx, head, resign(), t.appDb);
    // still head while on notice
    expect((await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(departments).where(eq(departments.id, d1))))[0]!.headEmployeeId).toBe(head);
    await completeLifecycleCase(ctx, c.id, {}, t.appDb);
    const ds = await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(departments));
    expect(ds.filter((d) => [d1, d2, other].includes(d.id)).every((d) => d.headEmployeeId === null)).toBe(true);
    const aud = await audits(tenantId, "department.updated");
    expect(aud.map((a) => a.entityId).sort()).toEqual([d1, d2].sort());
    expect(aud[0]!.before).toEqual({ headEmployeeId: head });
    expect(aud[0]!.after).toEqual({ headEmployeeId: null });
    expect((await row(tenantId, sub)).managerEmployeeId).toBe(head);
  });

  it("headcount drops after exit so a create at the plan limit succeeds again", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const ids: string[] = [];
    for (let i = 0; i < 25; i++) ids.push(await emp(tenantId, { employeeNo: `L${i}` }));
    const person = { firstName: "N", lastName: "P", employmentType: "permanent", joinedOn: "2026-01-05" };
    expect(((await rejection(createEmployee(ctx, person, t.appDb))) as ConflictError).code).toBe("PLAN_LIMIT");
    const c = await startLifecycleCase(ctx, ids[0]!, resign(), t.appDb);
    expect(((await rejection(createEmployee(ctx, person, t.appDb))) as ConflictError).code).toBe("PLAN_LIMIT");
    await completeLifecycleCase(ctx, c.id, {}, t.appDb);
    await expect(createEmployee(ctx, person, t.appDb)).resolves.toBeTruthy();
  });

  it("completing the same case twice in parallel exits once", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const id = await emp(tenantId);
    const c = await startLifecycleCase(ctx, id, resign(), t.appDb);
    const rs = await Promise.allSettled([completeLifecycleCase(ctx, c.id, {}, t.appDb), completeLifecycleCase(ctx, c.id, {}, t.appDb)]);
    expect(rs.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await events(tenantId, "EmployeeExited")).toHaveLength(1);
    const rows = await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(lifecycleCases));
    expect(rows).toHaveLength(1);
  });


  it("exit note: the case reason is never copied to history; only lifecycle readers see exit notes", async () => {
    const tenantId = await newTenant();
    const hr = await ctxWithHrm(t, tenantId, ALL);
    const dept = await mkDepartment(t, tenantId);
    const id = await emp(tenantId, { departmentId: dept });
    const c = await startLifecycleCase(hr, id, resign({ reason: "Harassment complaint" }), t.appDb);
    await completeLifecycleCase(hr, c.id, { note: "Handover done" }, t.appDb);
    const manager = await ctxWithHrm(t, tenantId, { "hrm.employee.read": "department" }, { departmentIds: [dept] });
    const hrHist = await listEmploymentHistory(hr, id, t.appDb);
    expect(hrHist.find((h) => h.changeType === "exit")?.note).toBe("Handover done");
    const mgrHist = await listEmploymentHistory(manager, id, t.appDb);
    expect(mgrHist.find((h) => h.changeType === "exit")).toMatchObject({ note: null });
    expect(JSON.stringify(mgrHist)).not.toContain("Handover done");
    // reason alone (no completion note) never lands in history, even for HR
    const id2 = await emp(tenantId);
    const c2 = await startLifecycleCase(hr, id2, resign({ reason: "Harassment complaint" }), t.appDb);
    await completeLifecycleCase(hr, c2.id, {}, t.appDb);
    expect((await listEmploymentHistory(hr, id2, t.appDb)).find((h) => h.changeType === "exit")?.note).toBeNull();
    expect(JSON.stringify(await listEmploymentHistory(hr, id2, t.appDb))).not.toContain("Harassment");
  });

  it("exit detaches the employee from still-pending invitations; accepting then creates an unlinked login", async () => {
    const p = await provision(t);
    const hr = await ctxWithHrm(t, p.tenantId, ALL);
    const id = await emp(p.tenantId);
    const mailer = createMemoryMailer();
    await inviteUser(p.ownerCtx, mailer, { email: "leaver@example.com", roleIds: [await roleIdByKey(t, p.tenantId, "employee")], employeeId: id }, t.appDb);
    await flushPendingMail();
    const token = new URL(/https?:\/\/\S+/.exec(mailer.outbox[mailer.outbox.length - 1]!.text)![0]).searchParams.get("token")!;
    const c = await startLifecycleCase(hr, id, resign(), t.appDb);
    await completeLifecycleCase(hr, c.id, {}, t.appDb);
    const inv = await asTenant(t.migratorDb, p.tenantId, (tx) => tx.select().from(invitations));
    expect(inv).toHaveLength(1);
    expect(inv[0]!.employeeId).toBeNull();
    expect(inv[0]!.acceptedAt).toBeNull();
    expect((await audits(p.tenantId, "employee.exited"))[0]!.after).toMatchObject({ invitationsDetached: 1 });
    expect((await acceptInvitation(t.appDb, { token, name: "Leaver", password: "purple monkey dishwasher" })).ok).toBe(true);
    const linked = await asTenant(t.migratorDb, p.tenantId, (tx) => tx.select().from(memberships).where(eq(memberships.employeeId, id)));
    expect(linked).toHaveLength(0);
  });

  it("an emergency-contact add racing the exit never leaves a contact on an exited employee", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, [...ALL, "hrm.employee.update"]);
    for (let i = 0; i < 4; i++) {
      const id = await emp(tenantId);
      const c = await startLifecycleCase(ctx, id, resign(), t.appDb);
      const [a, b] = await Promise.allSettled([
        addEmergencyContact(ctx, id, { name: "Kin", relationship: "Sibling", phone: "0771234567" }, t.appDb),
        completeLifecycleCase(ctx, c.id, {}, t.appDb),
      ]);
      expect(b.status).toBe("fulfilled");
      const n = (await asTenant(t.migratorDb, tenantId, (tx) => tx.execute(sql`select count(*)::int as n from employee_emergency_contacts where employee_id = ${id}`))).rows[0] as { n: number };
      // Either the contact went in before the exit (add fulfilled) or it was refused: never added after.
      expect(n.n).toBe(a.status === "fulfilled" ? 1 : 0);
      if (a.status === "rejected") expect(a.reason).toBeInstanceOf(ConflictError);
    }
  });

  /** Tenant-timezone (Asia/Colombo) date `days` from today; negative for the past. */
  const daysFromNow = (days: number) => new Date(Date.parse(`${today()}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

  it("rejects dates too far ahead and a notice date before joining", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const id = await emp(tenantId, { joinedOn: "2026-02-10" });
    expect(await rejection(startLifecycleCase(ctx, id, resign({ lastWorkingDay: daysFromNow(400) }), t.appDb))).toBeInstanceOf(ValidationError);
    expect(await rejection(startLifecycleCase(ctx, id, resign({ noticeDate: "2026-02-01", lastWorkingDay: "2026-03-01" }), t.appDb))).toBeInstanceOf(ValidationError);
    await expect(startLifecycleCase(ctx, id, resign({ noticeDate: "2026-02-10", lastWorkingDay: daysFromNow(300) }), t.appDb)).resolves.toBeTruthy();
  });

  it("cannot complete an exit before the last working day", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const id = await emp(tenantId);
    const c = await startLifecycleCase(ctx, id, resign({ noticeDate: undefined, lastWorkingDay: daysFromNow(10) }), t.appDb);
    expect(((await rejection(completeLifecycleCase(ctx, c.id, {}, t.appDb))) as ConflictError).code).toBe("LAST_DAY_IN_FUTURE");
    expect((await row(tenantId, id)).status).toBe("on_notice");
    const d = await emp(tenantId);
    const today0 = await startLifecycleCase(ctx, d, resign({ noticeDate: undefined, lastWorkingDay: today() }), t.appDb);
    await completeLifecycleCase(ctx, today0.id, {}, t.appDb);
    expect((await row(tenantId, d)).status).toBe("resigned");
  });

  it("exit cancels every other open case (audited) and the cases become immutable", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const id = await emp(tenantId);
    const onb = await startLifecycleCase(ctx, id, { type: "onboarding" }, t.appDb);
    const r = await startLifecycleCase(ctx, id, resign(), t.appDb);
    await completeLifecycleCase(ctx, r.id, {}, t.appDb);
    const cases = await listLifecycleCases(ctx, id, t.appDb);
    expect(cases.find((c) => c.id === onb.id)!.status).toBe("cancelled");
    expect(await audits(tenantId, "lifecycle.cancelled")).toHaveLength(1);
    for (const run of [
      () => toggleChecklistItem(ctx, onb.id, "contract_signed", true, t.appDb),
      () => completeLifecycleCase(ctx, onb.id, {}, t.appDb),
      () => cancelLifecycleCase(ctx, onb.id, t.appDb),
    ]) {
      expect(((await rejection(run())) as ConflictError).code).toBe("EMPLOYEE_EXITED");
    }
  });

  it("two parallel toggles of different items both persist", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const id = await emp(tenantId);
    const c = await startLifecycleCase(ctx, id, { type: "onboarding" }, t.appDb);
    await Promise.all(c.checklist.map((i) => toggleChecklistItem(ctx, c.id, i.key, true, t.appDb)));
    const [after] = await listLifecycleCases(ctx, id, t.appDb);
    expect(after!.checklist.every((i) => i.done)).toBe(true);
  });

  it("a toggle racing completion never changes a completed case", async () => {
    for (let n = 0; n < 4; n++) {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, ALL);
      const id = await emp(tenantId);
      const c = await startLifecycleCase(ctx, id, { type: "onboarding" }, t.appDb);
      await doAll(ctx, c);
      await Promise.allSettled([
        toggleChecklistItem(ctx, c.id, "contract_signed", false, t.appDb),
        completeLifecycleCase(ctx, c.id, {}, t.appDb),
      ]);
      const [after] = await listLifecycleCases(ctx, id, t.appDb);
      if (after!.status === "completed") expect(after!.checklist.every((i) => i.done)).toBe(true);
      else expect(after!.status).toBe("open");
    }
  });

  it("an update racing the exit never leaves a half-state; later updates get EMPLOYEE_EXITED", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, [...ALL, "hrm.employee.update"]);
    const id = await emp(tenantId);
    const c = await startLifecycleCase(ctx, id, resign(), t.appDb);
    await Promise.allSettled([
      updateEmployee(ctx, id, { phone: "+94771234567" }, {}, t.appDb),
      completeLifecycleCase(ctx, c.id, {}, t.appDb),
    ]);
    expect(await row(tenantId, id)).toMatchObject({ status: "resigned", leftOn: "2026-03-01" });
    expect(((await rejection(updateEmployee(ctx, id, { phone: "+94771234568" }, {}, t.appDb))) as ConflictError).code).toBe("EMPLOYEE_EXITED");
  });

  it("a department cannot keep an exiting employee as head when assignment races the exit", async () => {
    for (let n = 0; n < 5; n++) {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, [...ALL, "hrm.department.manage"]);
      const x = await emp(tenantId);
      const dept = await mkDepartment(t, tenantId);
      const c = await startLifecycleCase(ctx, x, resign(), t.appDb);
      await Promise.allSettled([
        updateDepartment(ctx, dept, { headEmployeeId: x }, t.appDb),
        completeLifecycleCase(ctx, c.id, {}, t.appDb),
      ]);
      expect((await row(tenantId, x)).status).toBe("resigned");
      const ds = await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(departments));
      expect(ds.some((d) => d.headEmployeeId === x)).toBe(false);
    }
  });

  it("a department-scope head loses the headed department on exit (real context cache)", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, ALL);
    const own = await mkDepartment(t, tenantId);
    const headed = await mkDepartment(t, tenantId);
    const head = await emp(tenantId, { departmentId: own });
    await asTenant(t.migratorDb, tenantId, (tx) => tx.update(departments).set({ headEmployeeId: head }).where(eq(departments.id, headed)));
    const userId = await mkUser(t, "head");
    const membershipId = newId();
    const roleId = newId();
    await asTenant(t.migratorDb, tenantId, async (tx) => {
      await tx.insert(memberships).values({ id: membershipId, tenantId, userId, status: "active", employeeId: head });
      await tx.insert(roles).values({ id: roleId, tenantId, key: `r_${roleId}`, name: "scoped" });
      await tx.insert(rolePermissions).values({ tenantId, roleId, permissionCode: "hrm.employee.read", scope: "department" });
      await tx.insert(membershipRoles).values({ tenantId, membershipId, roleId });
    });
    const before = await ctxFor(t, userId, tenantId, defaultContextCache);
    expect([...before.departmentIds!].sort()).toEqual([own, headed].sort());
    const c = await startLifecycleCase(ctx, head, resign(), t.appDb);
    await completeLifecycleCase(ctx, c.id, {}, t.appDb);
    const after = await ctxFor(t, userId, tenantId, defaultContextCache);
    expect([...after.departmentIds!]).not.toContain(headed);
  });
});
