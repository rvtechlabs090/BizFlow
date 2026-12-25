import { z } from "zod";
import { ConflictError, NotFoundError } from "@/lib/errors";
import {
  assertModule,
  assertPermission,
  getAppDb,
  getMailer,
  inviteUser,
  setMembershipEmployee,
  withTenant,
  type Db,
  type Mailer,
  type RequestContext,
  type Tx,
} from "@/modules/core";
import { findEmployeeInScope, type EmployeeRow } from "../repo/employeeRepo";
import { findLinkedLogin, findMembershipEmployee, listLinkableMemberships } from "../repo/loginRepo";

const UPDATE = "hrm.employee.update";
const SENSITIVE = "hrm.employee.sensitive.read";
const EXITED = ["resigned", "terminated", "retired"];
const LINKABLE_LIMIT = 200;

export type EmployeeLoginState = {
  /** `email` is null unless the caller holds `core.user.read`. */
  linked: { membershipId: string; email: string | null; status: string } | null;
  linkable: { membershipId: string; email: string; name: string }[];
};

const notFound = () => new NotFoundError("Employee not found");
const asId = (id: string): string => {
  const p = z.uuid().safeParse(id);
  if (!p.success) throw notFound();
  return p.data.toLowerCase();
};

/**
 * The employee, verified inside the caller's `hrm.employee.update` scope BEFORE core is asked to
 * link anything, so a nonexistent or foreign-tenant id is a NotFoundError (never a raw FK error).
 */
async function editableEmployee(tx: Tx, ctx: RequestContext, id: string): Promise<EmployeeRow> {
  const row = await findEmployeeInScope(tx, ctx, UPDATE, id);
  if (!row) throw notFound();
  return row;
}

function assertNotExited(row: EmployeeRow): void {
  if (EXITED.includes(row.status)) throw new ConflictError("EMPLOYEE_EXITED", "This employee has left");
}

/*
 * Concurrency and audit (ruling): each function does its checks in ONE short tenant transaction and
 * holds no lock afterwards, then calls core on `db` (core's own transaction). Races are closed by the
 * partial unique index (core maps 23505 to EMPLOYEE_ALREADY_LINKED) and core's SELF/ALREADY checks.
 * Audit comes from core (`membership.employee_linked|unlinked`, `invitation.sent`), which is atomic
 * with the change; a duplicate hrm row could not be, so none is written.
 */

/**
 * Links a login (membership) to an employee. Needs `hrm.employee.update` on the employee (scoped; 404
 * outside it), `hrm.employee.sensitive.read` (a linked login gets own-scope access to the record,
 * sensitive fields included) AND `core.user.manage`. Exited employees and non-active logins cannot be
 * linked. A member can never change the link on their own membership (SELF_LINK_CHANGE); one employee
 * has at most one login (EMPLOYEE_ALREADY_LINKED); a login already linked to another employee must be
 * unlinked first (LOGIN_ALREADY_LINKED).
 */
export async function linkEmployeeLogin(
  ctx: RequestContext,
  employeeId: string,
  membershipId: string,
  db: Db = getAppDb(),
): Promise<void> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, UPDATE);
  assertPermission(ctx, SENSITIVE);
  assertPermission(ctx, "core.user.manage");
  const eid = asId(employeeId);
  const mid = z.uuid().safeParse(membershipId);
  if (!mid.success) throw new NotFoundError("Member not found");
  const targetId = mid.data.toLowerCase();
  const already = await withTenant(
    ctx.tenantId,
    async (tx) => {
      const emp = await editableEmployee(tx, ctx, eid);
      assertNotExited(emp);
      if (targetId === ctx.membershipId.toLowerCase()) {
        throw new ConflictError("SELF_LINK_CHANGE", "You cannot change the employee link on your own login");
      }
      const m = await findMembershipEmployee(tx, ctx.tenantId, targetId);
      if (!m) throw new NotFoundError("Member not found");
      if (m.employeeId === eid) return true;
      if (await findLinkedLogin(tx, ctx.tenantId, eid)) {
        throw new ConflictError("EMPLOYEE_ALREADY_LINKED", "That employee is already linked to a login");
      }
      if (m.employeeId) throw new ConflictError("LOGIN_ALREADY_LINKED", "That login is already linked to another employee");
      if (m.status !== "active") throw new ConflictError("LOGIN_NOT_ACTIVE", "That login is not active");
      return false;
    },
    db,
  );
  if (already) return;
  await setMembershipEmployee(ctx, targetId, eid, db);
}

/**
 * Removes the login link of an employee (no-op when none). Needs `hrm.employee.update` (scoped) and
 * `core.user.manage`. Unlike linking it IS allowed for an exited employee, so HR can detach a leaver.
 */
export async function unlinkEmployeeLogin(ctx: RequestContext, employeeId: string, db: Db = getAppDb()): Promise<void> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, UPDATE);
  assertPermission(ctx, "core.user.manage");
  const eid = asId(employeeId);
  const login = await withTenant(
    ctx.tenantId,
    async (tx) => {
      await editableEmployee(tx, ctx, eid);
      return findLinkedLogin(tx, ctx.tenantId, eid);
    },
    db,
  );
  if (!login) return;
  await setMembershipEmployee(ctx, login.membershipId, null, db);
}

/**
 * Invites an email to the business with the new membership linked to this employee on accept.
 * Needs `hrm.employee.update` (scoped), `hrm.employee.sensitive.read`, `core.user.invite` and
 * `core.user.manage`. Exited or already-linked employees are rejected.
 */
export async function inviteEmployeeLogin(
  ctx: RequestContext,
  employeeId: string,
  input: { email: string; roleIds: string[] },
  db: Db = getAppDb(),
  mailer: Mailer = getMailer(),
): Promise<void> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, UPDATE);
  assertPermission(ctx, SENSITIVE);
  assertPermission(ctx, "core.user.invite");
  assertPermission(ctx, "core.user.manage");
  const eid = asId(employeeId);
  await withTenant(
    ctx.tenantId,
    async (tx) => {
      const emp = await editableEmployee(tx, ctx, eid);
      assertNotExited(emp);
      if (await findLinkedLogin(tx, ctx.tenantId, eid)) {
        throw new ConflictError("EMPLOYEE_ALREADY_LINKED", "That employee is already linked to a login");
      }
    },
    db,
  );
  await inviteUser(ctx, mailer, { email: input?.email, roleIds: input?.roleIds, employeeId: eid }, db);
}

/**
 * The employee's login link and, for holders of `core.user.read` at scope `all`, the active logins
 * that could be linked (id, email, name only). The linked login's email is shown only to holders of
 * `core.user.read`. Needs `hrm.employee.update` on the employee.
 */
export async function getEmployeeLoginState(
  ctx: RequestContext,
  employeeId: string,
  db: Db = getAppDb(),
): Promise<EmployeeLoginState> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, UPDATE);
  const eid = asId(employeeId);
  const canRead = ctx.permissions.has("core.user.read");
  const canListLogins = ctx.permissions.get("core.user.read") === "all";
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await editableEmployee(tx, ctx, eid);
      const found = await findLinkedLogin(tx, ctx.tenantId, eid);
      const linked = found ? { ...found, email: canRead ? found.email : null } : null;
      const linkable =
        canListLogins && !found ? await listLinkableMemberships(tx, ctx.tenantId, ctx.membershipId, LINKABLE_LIMIT) : [];
      return { linked, linkable };
    },
    db,
  );
}
