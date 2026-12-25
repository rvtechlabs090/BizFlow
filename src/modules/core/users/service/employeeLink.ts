import { z } from "zod";
import { ConflictError, NotFoundError } from "@/lib/errors";
import { getAppDb, type Db } from "../../db/client";
import { recordAudit } from "../../audit/audit";
import { assertPermission } from "../../authz/assert";
import type { RequestContext } from "../../tenancy/context";
import { invalidateMembershipCache } from "../../tenancy/contextCache";
import { withTenant } from "../../tenancy/withTenant";
import { findMembershipLink, setMembershipEmployeeId } from "../repo/memberRepo";

const idSchema = z.uuid();

function pgCode(err: unknown): string | undefined {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | undefined;
  const c = e?.cause?.code ?? e?.code;
  return typeof c === "string" ? c : undefined;
}

/**
 * Links (or, with `null`, unlinks) a membership to an employee record. Needs `core.user.manage`;
 * HR-side permission on the employee is checked by the caller (hrm). A member can never change the
 * link on their OWN membership (SELF_LINK_CHANGE), which stops privilege escalation through `own`
 * scope. One employee can be linked to at most one login (EMPLOYEE_ALREADY_LINKED).
 * An unknown membership, a malformed id or (once the FK exists) an employee outside the tenant is
 * NotFoundError.
 */
export async function setMembershipEmployee(
  ctx: RequestContext,
  membershipId: string,
  employeeId: string | null,
  db: Db = getAppDb(),
): Promise<void> {
  assertPermission(ctx, "core.user.manage");
  if (membershipId === ctx.membershipId) {
    throw new ConflictError("SELF_LINK_CHANGE", "You cannot change the employee link on your own login");
  }
  const mid = idSchema.safeParse(membershipId);
  const eid = employeeId === null ? null : idSchema.safeParse(employeeId);
  if (!mid.success || (eid && !eid.success)) throw new NotFoundError("Not found");
  const newEmployeeId = eid && eid.success ? eid.data : null;

  await withTenant(
    ctx.tenantId,
    async (tx) => {
      const current = await findMembershipLink(tx, mid.data);
      if (!current) throw new NotFoundError("Member not found");
      try {
        await tx.transaction((sp) => setMembershipEmployeeId(sp, mid.data, newEmployeeId));
      } catch (err) {
        const code = pgCode(err);
        if (code === "23505") {
          throw new ConflictError("EMPLOYEE_ALREADY_LINKED", "That employee is already linked to a login");
        }
        if (code === "23503") throw new NotFoundError("Employee not found");
        throw err;
      }
      await recordAudit(tx, ctx, {
        action: newEmployeeId ? "membership.employee_linked" : "membership.employee_unlinked",
        entityType: "membership",
        entityId: mid.data,
        before: { employeeId: current.employeeId },
        after: { employeeId: newEmployeeId },
      });
    },
    db,
  );
  invalidateMembershipCache(mid.data);
}
