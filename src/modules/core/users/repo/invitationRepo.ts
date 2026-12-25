import { and, count, desc, eq, gt, isNull } from "drizzle-orm";
import type { Tx } from "../../db/client";
import {
  invitations,
  membershipRoles,
  memberships,
  plans,
  subscriptions,
  tenants,
  users,
} from "../../db/schema";

/** Tenant-scoped queries (call inside `withTenant`), except `users`/`tenants`/`plans` which are global. */

export async function findUserByEmail(tx: Tx, email: string) {
  const [u] = await tx
    .select({ id: users.id, name: users.name, status: users.status, emailVerifiedAt: users.emailVerifiedAt })
    .from(users)
    .where(eq(users.email, email));
  return u ?? null;
}

export async function findMembershipByUser(tx: Tx, userId: string) {
  const [m] = await tx
    .select({ id: memberships.id, status: memberships.status })
    .from(memberships)
    .where(eq(memberships.userId, userId));
  return m ?? null;
}

/** Latest subscription's plan limit for the current tenant; undefined when there is no subscription. */
export async function findMaxUsers(tx: Tx): Promise<{ maxUsers: number | null } | null> {
  const [r] = await tx
    .select({ maxUsers: plans.maxUsers })
    .from(subscriptions)
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .orderBy(desc(subscriptions.createdAt), desc(subscriptions.id))
    .limit(1);
  return r ?? null;
}

export async function countSeatsInUse(tx: Tx, now: Date, excludeEmail: string): Promise<number> {
  const [m] = await tx
    .select({ n: count() })
    .from(memberships)
    .where(eq(memberships.status, "active"));
  const pending = await tx
    .select({ email: invitations.email })
    .from(invitations)
    .where(and(isNull(invitations.acceptedAt), gt(invitations.expiresAt, now)));
  // The pending invitation for `excludeEmail` is about to be replaced, so it does not hold a seat.
  return (m?.n ?? 0) + pending.filter((p) => p.email !== excludeEmail).length;
}

/**
 * Revokes pending invitations for an email. There is no `revoked_at` column: revocation sets
 * `expires_at = now`, so the token fails the `expires_at > now` check exactly like an expired one
 * (identical `{ok:false}`), and it no longer counts as a pending seat.
 */
export async function revokePending(tx: Tx, email: string, now: Date): Promise<void> {
  await tx
    .update(invitations)
    .set({ expiresAt: now, updatedAt: now })
    .where(and(eq(invitations.email, email), isNull(invitations.acceptedAt), gt(invitations.expiresAt, now)));
}

export async function insertInvitation(
  tx: Tx,
  row: {
    tenantId: string;
    email: string;
    roleIds: string[];
    tokenHash: string;
    expiresAt: Date;
    invitedBy: string;
    employeeId?: string;
  },
): Promise<string> {
  const [r] = await tx.insert(invitations).values(row).returning({ id: invitations.id });
  return r!.id;
}

export async function findMailContext(tx: Tx, tenantId: string, inviterUserId: string) {
  const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
  const [u] = await tx.select({ name: users.name }).from(users).where(eq(users.id, inviterUserId));
  return { businessName: t?.name ?? "your business", inviterName: u?.name ?? null };
}

/** Read-only peek at a pending invitation by hash (does not consume). */
export async function peekPending(tx: Tx, tokenHash: string, now: Date) {
  const [r] = await tx
    .select()
    .from(invitations)
    .where(and(eq(invitations.tokenHash, tokenHash), isNull(invitations.acceptedAt), gt(invitations.expiresAt, now)));
  return r ?? null;
}

/** Atomic single-use consumption: at most one concurrent caller gets the row. */
export async function consumeInvitation(tx: Tx, tokenHash: string, now: Date): Promise<boolean> {
  const rows = await tx
    .update(invitations)
    .set({ acceptedAt: now, updatedAt: now })
    .where(and(eq(invitations.tokenHash, tokenHash), isNull(invitations.acceptedAt), gt(invitations.expiresAt, now)))
    .returning({ id: invitations.id });
  return rows.length === 1;
}

/** Inserts the user unless the email exists (race with a concurrent signup); returns the user id either way. */
export async function insertUserIfAbsent(
  tx: Tx,
  row: { email: string; name: string; passwordHash: string; emailVerifiedAt: Date },
): Promise<{ id: string; created: boolean }> {
  const [r] = await tx.insert(users).values(row).onConflictDoNothing({ target: users.email }).returning({ id: users.id });
  if (r) return { id: r.id, created: true };
  const [u] = await tx.select({ id: users.id }).from(users).where(eq(users.email, row.email));
  return { id: u!.id, created: false };
}

export async function insertMembership(
  tx: Tx,
  row: { tenantId: string; userId: string; invitedBy: string | null },
): Promise<string> {
  const [m] = await tx
    .insert(memberships)
    .values({ ...row, status: "active" })
    .returning({ id: memberships.id });
  return m!.id;
}

export async function reactivateMembership(tx: Tx, membershipId: string, invitedBy: string | null) {
  await tx
    .update(memberships)
    .set({ status: "active", invitedBy, updatedAt: new Date() })
    .where(eq(memberships.id, membershipId));
  await tx.delete(membershipRoles).where(eq(membershipRoles.membershipId, membershipId));
}

export async function attachRoles(tx: Tx, tenantId: string, membershipId: string, roleIds: string[]) {
  if (roleIds.length === 0) return;
  await tx.insert(membershipRoles).values(roleIds.map((roleId) => ({ tenantId, membershipId, roleId })));
}

export async function findTenantStatus(tx: Tx, tenantId: string): Promise<string | null> {
  const [t] = await tx.select({ status: tenants.status }).from(tenants).where(eq(tenants.id, tenantId));
  return t?.status ?? null;
}

/**
 * Takes over an existing UNVERIFIED account for the invited mailbox owner: replaces name and
 * password hash, marks the email verified and clears lockout. Returns false if the account was
 * verified in the meantime (caller then fails the accept).
 */
export async function takeOverUnverifiedUser(
  tx: Tx,
  userId: string,
  fields: { name: string; passwordHash: string },
  now: Date,
): Promise<boolean> {
  const rows = await tx
    .update(users)
    .set({ ...fields, emailVerifiedAt: now, failedLogins: 0, lockedUntil: null, updatedAt: now })
    .where(and(eq(users.id, userId), isNull(users.emailVerifiedAt)))
    .returning({ id: users.id });
  return rows.length === 1;
}

/** The user's membership in the current tenant, only when both membership and user are active. */
export async function findActiveMembershipForUser(tx: Tx, userId: string): Promise<{ id: string } | null> {
  const [m] = await tx
    .select({ id: memberships.id })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.userId, userId), eq(memberships.status, "active"), eq(users.status, "active")));
  return m ?? null;
}

/**
 * Expires (expires_at = now) every pending invitation sent by `userId`; returns how many.
 * Used on offboarding so a disabled member's outstanding links stop working.
 */
export async function expirePendingByInviter(tx: Tx, userId: string, now: Date): Promise<number> {
  const rows = await tx
    .update(invitations)
    .set({ expiresAt: now, updatedAt: now })
    .where(and(eq(invitations.invitedBy, userId), isNull(invitations.acceptedAt), gt(invitations.expiresAt, now)))
    .returning({ id: invitations.id });
  return rows.length;
}

/**
 * Links the employee to the membership unless the membership already has one or another
 * membership holds that employee (unique index) or the employee does not exist (FK); caught in a
 * savepoint so the accept transaction survives. True when linked.
 */
export async function linkEmployeeIfFree(
  tx: Tx,
  membershipId: string,
  employeeId: string,
): Promise<boolean> {
  try {
    return await tx.transaction(async (sp) => {
      const rows = await sp
        .update(memberships)
        .set({ employeeId, updatedAt: new Date() })
        .where(and(eq(memberships.id, membershipId), isNull(memberships.employeeId)))
        .returning({ id: memberships.id });
      return rows.length === 1;
    });
  } catch (err) {
    const e = err as { code?: unknown; constraint?: unknown; cause?: { code?: unknown; constraint?: unknown } };
    const code = e.cause?.code ?? e.code;
    const constraint = e.cause?.constraint ?? e.constraint;
    // Employee already linked elsewhere, or (with the employees FK) unknown to this tenant.
    if (code === "23505" && (constraint === undefined || constraint === "memberships_tenant_employee_uniq")) return false;
    if (code === "23503") return false;
    throw err;
  }
}
