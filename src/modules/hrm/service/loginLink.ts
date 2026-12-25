import { z } from "zod";
import { ConflictError, NotFoundError } from "@/lib/errors";
import {
  assertModule,
  assertPermission,
  getAppDb,
  getMailer,
  inviteUser,
  recordAudit,
  setMembershipEmployee,
  withTenant,
  type Db,
  type Mailer,
  type RequestContext,
  type Tx,
} from "@/modules/core";
import { findEmployeeInScope, lockTenantKey, type EmployeeRow } from "../repo/employeeRepo";
import { findLinkedLogin, findMembershipEmployee, listLinkableMemberships } from "../repo/loginRepo";

const UPDATE = "hrm.employee.update";
const EXITED = ["resigned", "terminated", "retired"];
const LINKABLE_LIMIT = 200;

export type EmployeeLoginState = {
  linked: { membershipId: string; email: string; status: string } | null;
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

/**
 * Links a login (membership) to an employee. Needs `hrm.employee.update` on the employee (scoped; 404
 * outside it) AND `core.user.manage`. Exited employees cannot be linked. A member can never change
 * the link on their own membership (SELF_LINK_CHANGE); one employee has at most one login
 * (EMPLOYEE_ALREADY_LINKED); a login already linked to another employee must be unlinked first
 * (LOGIN_ALREADY_LINKED). Serialises with create/exit through the tenant `employees` lock.
 * Audit (ids only): `employee.login_linked`, plus core's `membership.employee_linked`.
 */
export async function linkEmployeeLogin(
  ctx: RequestContext,
  employeeId: string,
  membershipId: string,
  db: Db = getAppDb(),
): Promise<void> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, UPDATE);
  assertPermission(ctx, "core.user.manage");
  const eid = asId(employeeId);
  const mid = z.uuid().safeParse(membershipId);
  if (!mid.success) throw new NotFoundError("Member not found");
  const targetId = mid.data.toLowerCase();
  await withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantKey(tx, ctx.tenantId, "employees");
      const emp = await editableEmployee(tx, ctx, eid);
      assertNotExited(emp);
      if (targetId === ctx.membershipId.toLowerCase()) {
        throw new ConflictError("SELF_LINK_CHANGE", "You cannot change the employee link on your own login");
      }
      const m = await findMembershipEmployee(tx, ctx.tenantId, targetId);
      if (!m) throw new NotFoundError("Member not found");
      if (m.employeeId === eid) return; // already linked to this employee: nothing to do
      if (await findLinkedLogin(tx, ctx.tenantId, eid)) {
        throw new ConflictError("EMPLOYEE_ALREADY_LINKED", "That employee is already linked to a login");
      }
      if (m.employeeId) throw new ConflictError("LOGIN_ALREADY_LINKED", "That login is already linked to another employee");
      // Core commits in its own transaction while we hold the employees lock.
      await setMembershipEmployee(ctx, targetId, eid, db);
      await recordAudit(tx, ctx, {
        action: "employee.login_linked",
        entityType: "employee",
        entityId: eid,
        after: { employeeId: eid, membershipId: targetId },
      });
    },
    db,
  );
}

/**
 * Removes the login link of an employee (no-op when none). Same permissions and lock as linking;
 * unlike linking it IS allowed for an exited employee, so HR can detach a leaver's login.
 * Audit (ids only): `employee.login_unlinked`.
 */
export async function unlinkEmployeeLogin(ctx: RequestContext, employeeId: string, db: Db = getAppDb()): Promise<void> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, UPDATE);
  assertPermission(ctx, "core.user.manage");
  const eid = asId(employeeId);
  await withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantKey(tx, ctx.tenantId, "employees");
      await editableEmployee(tx, ctx, eid);
      const login = await findLinkedLogin(tx, ctx.tenantId, eid);
      if (!login) return;
      await setMembershipEmployee(ctx, login.membershipId, null, db);
      await recordAudit(tx, ctx, {
        action: "employee.login_unlinked",
        entityType: "employee",
        entityId: eid,
        before: { employeeId: eid, membershipId: login.membershipId },
      });
    },
    db,
  );
}

/**
 * Invites an email to the business with the new membership linked to this employee on accept.
 * Needs `hrm.employee.update` on the employee, `core.user.invite` and `core.user.manage`. Exited or
 * already-linked employees are rejected. The invitation email is audited by core only; the hrm
 * audit row (`employee.login_invited`) holds ids.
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
  assertPermission(ctx, "core.user.invite");
  assertPermission(ctx, "core.user.manage");
  const eid = asId(employeeId);
  await withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantKey(tx, ctx.tenantId, "employees");
      const emp = await editableEmployee(tx, ctx, eid);
      assertNotExited(emp);
      if (await findLinkedLogin(tx, ctx.tenantId, eid)) {
        throw new ConflictError("EMPLOYEE_ALREADY_LINKED", "That employee is already linked to a login");
      }
      const { invitationId } = await inviteUser(
        ctx,
        mailer,
        { email: input?.email, roleIds: input?.roleIds, employeeId: eid },
        db,
      );
      await recordAudit(tx, ctx, {
        action: "employee.login_invited",
        entityType: "employee",
        entityId: eid,
        after: { employeeId: eid, invitationId },
      });
    },
    db,
  );
}

/**
 * The employee's login link and, for holders of `core.user.read` at scope `all`, the active logins
 * that could be linked (id, email, name only). Needs `hrm.employee.update` on the employee.
 */
export async function getEmployeeLoginState(
  ctx: RequestContext,
  employeeId: string,
  db: Db = getAppDb(),
): Promise<EmployeeLoginState> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, UPDATE);
  const eid = asId(employeeId);
  const canListLogins = ctx.permissions.get("core.user.read") === "all";
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await editableEmployee(tx, ctx, eid);
      const linked = (await findLinkedLogin(tx, ctx.tenantId, eid)) ?? null;
      const linkable =
        canListLogins && !linked ? await listLinkableMemberships(tx, ctx.tenantId, ctx.membershipId, LINKABLE_LIMIT) : [];
      return { linked, linkable };
    },
    db,
  );
}
