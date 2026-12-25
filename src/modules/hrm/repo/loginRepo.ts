import { sql } from "drizzle-orm";
import type { Tx } from "@/modules/core";

/** `memberships` and `users` are core tables: hrm reads them by name only (no schema import). */

export type LoginRow = { membershipId: string; email: string; status: string };
export type LinkableRow = { membershipId: string; email: string; name: string };

/** The membership linked to `employeeId`, with its login email and status. */
export async function findLinkedLogin(tx: Tx, tenantId: string, employeeId: string): Promise<LoginRow | undefined> {
  const r = await tx.execute(sql`
    select m.id as "membershipId", u.email as email, m.status as status
    from memberships m join users u on u.id = m.user_id
    where m.tenant_id = ${tenantId} and m.employee_id = ${employeeId}
    limit 1`);
  return r.rows[0] as LoginRow | undefined;
}

/** A membership of the tenant and the employee it is currently linked to (if any). */
export async function findMembershipEmployee(
  tx: Tx,
  tenantId: string,
  membershipId: string,
): Promise<{ id: string; employeeId: string | null; status: string } | undefined> {
  const r = await tx.execute(sql`
    select id, employee_id as "employeeId", status
    from memberships where tenant_id = ${tenantId} and id = ${membershipId} limit 1`);
  return r.rows[0] as { id: string; employeeId: string | null; status: string } | undefined;
}

/** Active memberships without a linked employee (id, email, name only), excluding `exceptMembershipId`. */
export async function listLinkableMemberships(
  tx: Tx,
  tenantId: string,
  exceptMembershipId: string,
  limit: number,
): Promise<LinkableRow[]> {
  const r = await tx.execute(sql`
    select m.id as "membershipId", u.email as email, u.name as name
    from memberships m join users u on u.id = m.user_id
    where m.tenant_id = ${tenantId} and m.status = 'active' and m.employee_id is null and m.id <> ${exceptMembershipId}
    order by u.email asc, m.id asc
    limit ${limit}`);
  return r.rows as LinkableRow[];
}
