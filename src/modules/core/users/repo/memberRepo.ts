import { and, asc, count, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { Tx } from "../../db/client";
import { membershipRoles, memberships, roles, users } from "../../db/schema";

export type MemberRow = {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  status: string;
  createdAt: Date;
};

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

function filters(q: { search?: string; onlyMembershipId?: string }) {
  const conds = [];
  if (q.onlyMembershipId) conds.push(eq(memberships.id, q.onlyMembershipId));
  if (q.search) {
    const pattern = `%${escapeLike(q.search)}%`;
    conds.push(
      or(sql`${users.name} ilike ${pattern} escape '\\'`, sql`${users.email}::text ilike ${pattern} escape '\\'`),
    );
  }
  return conds.length ? and(...conds) : undefined;
}

/** Tenant-scoped (RLS on memberships). `users` is global but joined only through memberships. */
export async function pageMembers(
  tx: Tx,
  q: { search?: string; onlyMembershipId?: string; limit: number; offset: number },
): Promise<{ rows: MemberRow[]; total: number }> {
  const where = filters(q);
  const [c] = await tx
    .select({ n: count() })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(where);
  const rows = await tx
    .select({
      membershipId: memberships.id,
      userId: users.id,
      name: users.name,
      email: users.email,
      status: memberships.status,
      createdAt: memberships.createdAt,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(where)
    .orderBy(asc(memberships.createdAt), asc(memberships.id))
    .limit(q.limit)
    .offset(q.offset);
  return { rows, total: c?.n ?? 0 };
}

export async function rolesForMemberships(
  tx: Tx,
  membershipIds: string[],
): Promise<Map<string, { id: string; name: string }[]>> {
  const out = new Map<string, { id: string; name: string }[]>();
  if (membershipIds.length === 0) return out;
  const rows = await tx
    .select({ membershipId: membershipRoles.membershipId, id: roles.id, name: roles.name })
    .from(membershipRoles)
    .innerJoin(roles, eq(roles.id, membershipRoles.roleId))
    .where(inArray(membershipRoles.membershipId, membershipIds))
    .orderBy(asc(roles.name), asc(roles.id));
  for (const r of rows) {
    const l = out.get(r.membershipId) ?? [];
    l.push({ id: r.id, name: r.name });
    out.set(r.membershipId, l);
  }
  return out;
}

export async function findMembership(tx: Tx, membershipId: string) {
  const [m] = await tx
    .select({ id: memberships.id, userId: memberships.userId, status: memberships.status })
    .from(memberships)
    .where(eq(memberships.id, membershipId));
  return m ?? null;
}

export async function listMembershipRoleIds(tx: Tx, membershipId: string): Promise<string[]> {
  const rows = await tx
    .select({ roleId: membershipRoles.roleId })
    .from(membershipRoles)
    .where(eq(membershipRoles.membershipId, membershipId))
    .orderBy(asc(membershipRoles.roleId));
  return rows.map((r) => r.roleId);
}

export async function replaceMembershipRoles(
  tx: Tx,
  tenantId: string,
  membershipId: string,
  roleIds: readonly string[],
): Promise<void> {
  await tx.delete(membershipRoles).where(eq(membershipRoles.membershipId, membershipId));
  if (roleIds.length === 0) return;
  await tx.insert(membershipRoles).values(roleIds.map((roleId) => ({ tenantId, membershipId, roleId })));
}

export async function setMembershipStatus(tx: Tx, membershipId: string, status: "active" | "disabled") {
  await tx
    .update(memberships)
    .set({ status, updatedAt: new Date() })
    .where(eq(memberships.id, membershipId));
}

/** Active memberships (other than `excludeMembershipId`) that hold the system Owner role. */
export async function countOtherActiveOwners(tx: Tx, excludeMembershipId: string): Promise<number> {
  const [r] = await tx
    .select({ n: count() })
    .from(memberships)
    .innerJoin(membershipRoles, eq(membershipRoles.membershipId, memberships.id))
    .innerJoin(roles, eq(roles.id, membershipRoles.roleId))
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.status, "active"),
        eq(users.status, "active"),
        eq(roles.key, "owner"),
        eq(roles.isSystem, true),
        ne(memberships.id, excludeMembershipId),
      ),
    );
  return r?.n ?? 0;
}

/** The tenant's system Owner role id (null only if the tenant was never provisioned). */
export async function findOwnerRoleId(tx: Tx): Promise<string | null> {
  const [r] = await tx
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.key, "owner"), eq(roles.isSystem, true)));
  return r?.id ?? null;
}

export async function findMembershipLink(tx: Tx, membershipId: string) {
  const [m] = await tx
    .select({ id: memberships.id, employeeId: memberships.employeeId })
    .from(memberships)
    .where(eq(memberships.id, membershipId));
  return m ?? null;
}

/**
 * Sets the link. Linking only succeeds when the membership has no employee yet or already has this
 * one (the guard is part of the UPDATE, so concurrent links of one login serialise on the row lock);
 * unlinking (`null`) is unconditional. Returns false when the guard rejected the change.
 */
export async function setMembershipEmployeeId(
  tx: Tx,
  membershipId: string,
  employeeId: string | null,
): Promise<boolean> {
  const guard =
    employeeId === null
      ? undefined
      : or(isNull(memberships.employeeId), eq(memberships.employeeId, employeeId));
  const rows = await tx
    .update(memberships)
    .set({ employeeId, updatedAt: new Date() })
    .where(and(eq(memberships.id, membershipId), guard))
    .returning({ id: memberships.id });
  return rows.length > 0;
}
