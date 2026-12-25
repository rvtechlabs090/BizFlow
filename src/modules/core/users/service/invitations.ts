import { z } from "zod";
import { env } from "@/lib/env";
import { ConflictError, ForbiddenError } from "@/lib/errors";
import { getAppDb, type Db, type Tx } from "../../db/client";
import { recordAudit, type AuditContext } from "../../audit/audit";
import { assertPermission } from "../../authz/assert";
import type { RequestContext } from "../../tenancy/context";
import { withTenant } from "../../tenancy/withTenant";
import { sendDetached } from "../../auth/mailDispatch";
import type { Mailer } from "../../auth/mailer";
import { hashPassword, validatePasswordPolicy } from "../../auth/password";
import { generateToken, hashToken } from "../../auth/tokens";
import { passwordPolicyMessage } from "../../auth/validation";
import { invalidateMembershipCache } from "../../tenancy/contextCache";
import { invalidateUnusedTokens, revokeUserSessions } from "../../auth/repo/emailTokenRepo";
import { advisoryLock } from "../repo/lockRepo";
import {
  attachRoles,
  consumeInvitation,
  countSeatsInUse,
  findActiveMembershipForUser,
  findMailContext,
  findMaxUsers,
  findMembershipByUser,
  findUserByEmail,
  insertInvitation,
  insertMembership,
  insertUserIfAbsent,
  linkEmployeeIfFree,
  peekPending,
  reactivateMembership,
  revokePending,
  findTenantStatus,
  takeOverUnverifiedUser,
} from "../repo/invitationRepo";
import { findOwnerRoleId, listMembershipRoleIds } from "../repo/memberRepo";
import { findRolesByIds, listGrantsForRoles } from "../repo/roleRepo";
import { widestScope } from "../../authz/scope";
import { invitationEmail } from "../mailTemplates";
import { acceptSchema, fieldValidationError, inviteSchema, parseOrThrow } from "../validation/schemas";
import { assertCanGrantRoles, isOwnerRole, requireTenantRoles } from "./shared";
import type { Scope } from "../../tenancy/context";

export const INVITATION_TTL_MS = 7 * 24 * 3_600_000;

const tenantIdSchema = z.uuid();

/**
 * Invites an email to the caller's tenant and mails a single-use link (`<tenantId>.<secret>`; only
 * SHA-256(secret) is stored). Mail is sent detached, after the transaction commits.
 *
 * - needs `core.user.invite`; role ids must exist in THIS tenant (ValidationError otherwise).
 * - the system Owner role can only be handed out by a caller who also holds `core.role.manage`
 *   (ForbiddenError OWNER_ROLE_RESTRICTED).
 * - plan `max_users` counts active memberships + pending unexpired invitations (PLAN_LIMIT).
 * - an email that already has an ACTIVE membership is refused (ALREADY_MEMBER); a pending invitation
 *   for the same email is revoked (expired immediately) and replaced.
 */
export async function inviteUser(
  ctx: RequestContext,
  mailer: Mailer,
  input: { email: string; roleIds: string[]; employeeId?: string },
  db: Db = getAppDb(),
  now: () => Date = () => new Date(),
): Promise<{ invitationId: string }> {
  assertPermission(ctx, "core.user.invite");
  // Linking an employee is the same power as setMembershipEmployee.
  if (input?.employeeId !== undefined) assertPermission(ctx, "core.user.manage");
  const data = parseOrThrow(inviteSchema, input);
  const at = now();

  const out = await withTenant(
    ctx.tenantId,
    async (tx) => {
      const roles = await requireTenantRoles(tx, data.roleIds);
      if (roles.some(isOwnerRole) && !ctx.permissions.has("core.role.manage")) {
        throw new ForbiddenError("OWNER_ROLE_RESTRICTED", "Only role managers can assign the Owner role");
      }
      await assertCanGrantRoles(tx, ctx, roles.map((r) => r.id));
      await advisoryLock(tx, `invite:${ctx.tenantId}`);

      const user = await findUserByEmail(tx, data.email);
      if (user) {
        if (user.status !== "active") {
          throw new ConflictError("USER_NOT_INVITABLE", "This account cannot be invited");
        }
        const m = await findMembershipByUser(tx, user.id);
        if (m && m.status !== "disabled") {
          throw new ConflictError("ALREADY_MEMBER", "This person is already a member");
        }
      }
      const limit = await findMaxUsers(tx);
      if (limit && limit.maxUsers !== null) {
        const seats = await countSeatsInUse(tx, at, data.email);
        if (seats >= limit.maxUsers) {
          throw new ConflictError("PLAN_LIMIT", "User limit of your plan reached");
        }
      }

      await revokePending(tx, data.email, at);
      const secret = generateToken();
      const invitationId = await insertInvitation(tx, {
        tenantId: ctx.tenantId,
        email: data.email,
        roleIds: roles.map((r) => r.id),
        tokenHash: secret.hash,
        expiresAt: new Date(at.getTime() + INVITATION_TTL_MS),
        invitedBy: ctx.userId,
        employeeId: data.employeeId,
      });
      await recordAudit(tx, ctx, {
        action: "invitation.sent",
        entityType: "invitation",
        entityId: invitationId,
        after: { email: data.email, roleIds: roles.map((r) => r.id), employeeId: data.employeeId },
      });
      const mail = await findMailContext(tx, ctx.tenantId, ctx.userId);
      return { invitationId, token: `${ctx.tenantId}.${secret.token}`, ...mail };
    },
    db,
  );

  const url = `${env.APP_URL.replace(/\/+$/, "")}/accept-invite?token=${encodeURIComponent(out.token)}`;
  sendDetached(
    mailer,
    { to: data.email, ...invitationEmail(out.businessName, out.inviterName, url) },
    "invitation",
  );
  return { invitationId: out.invitationId };
}

/**
 * True while the inviter may still hand out the invited roles: they hold an ACTIVE membership
 * (user active too) and their CURRENT permissions still cover every grant of the invited roles
 * (an Owner covers everything). Invitations must not outlive their sender's authority.
 */
async function inviterMayStillGrant(tx: Tx, inviterUserId: string | null, roleIds: string[]): Promise<boolean> {
  if (!inviterUserId) return false;
  const membership = await findActiveMembershipForUser(tx, inviterUserId);
  if (!membership) return false;
  const ownerRoleId = await findOwnerRoleId(tx);
  const heldRoleIds = await listMembershipRoleIds(tx, membership.id);
  if (ownerRoleId && heldRoleIds.includes(ownerRoleId)) return true;
  const mine = new Map<string, Scope>();
  for (const g of await listGrantsForRoles(tx, heldRoleIds)) {
    const cur = mine.get(g.code);
    mine.set(g.code, cur ? widestScope(cur, g.scope) : g.scope);
  }
  if (!mine.has("core.user.invite")) return false;
  if (ownerRoleId && roleIds.includes(ownerRoleId) && !mine.has("core.role.manage")) return false;
  for (const g of await listGrantsForRoles(tx, roleIds)) {
    const m = mine.get(g.code);
    if (!m || widestScope(m, g.scope) !== m) return false;
  }
  return true;
}

/** Splits `<tenantId>.<secret>`; null for anything malformed. */
function parseToken(token: unknown): { tenantId: string; secret: string } | null {
  if (typeof token !== "string" || token.length > 300) return null;
  const dot = token.indexOf(".");
  if (dot < 0) return null;
  const tenantId = tenantIdSchema.safeParse(token.slice(0, dot));
  const secret = token.slice(dot + 1);
  if (!tenantId.success || secret.length === 0) return null;
  return { tenantId: tenantId.data, secret };
}

/**
 * Accepts an invitation. Every failure (malformed, unknown, expired, used, revoked, wrong tenant
 * prefix, tenant not active, user disabled, already a member, invitation roles missing, inviter no longer active or no longer
 * holding the invited roles' grants) returns the
 * identical `{ ok: false }`.
 *
 * The tenant id prefix is the ONE client-supplied tenant id in the system: it only opens the RLS
 * scope; authentication is the secret's hash, so a wrong prefix finds nothing.
 * New email, or an existing UNVERIFIED account: name and a policy-compliant password are required
 * (ValidationError BEFORE the token is consumed). A new user is created active and verified; an
 * unverified account is taken over (name and password replaced, verified, sessions revoked, pending
 * verify/reset tokens invalidated) so a pre-registering attacker cannot keep access. A VERIFIED
 * existing user only gets the membership; their password and name are never touched.
 * If the invitation carries an employee id, the new membership is linked to it when that employee is
 * still unlinked; otherwise (already linked, or unknown) the accept still succeeds, unlinked, and
 * `invitation.link_skipped` is audited.
 * Single transaction; the token is consumed atomically.
 */
export async function acceptInvitation(
  db: Db,
  input: { token: string; name?: string; password?: string },
  now: () => Date = () => new Date(),
  meta: { ip: string; requestId: string } = { ip: "unknown", requestId: "unknown" },
): Promise<{ ok: boolean }> {
  const parsed = parseToken(input?.token);
  if (!parsed) return { ok: false };
  const data = parseOrThrow(acceptSchema, { name: input.name, password: input.password });
  const at = now();
  const tokenHash = hashToken(parsed.secret);

  const result = await withTenant(
    parsed.tenantId,
    async (tx): Promise<{ ok: boolean; reactivatedId?: string }> => {
      const inv = await peekPending(tx, tokenHash, at);
      if (!inv) return { ok: false };
      if ((await findTenantStatus(tx, parsed.tenantId)) !== "active") return { ok: false };
      const wantedRoles = [...new Set(inv.roleIds)];
      const roleIds = (await findRolesByIds(tx, wantedRoles)).map((r) => r.id);
      if (roleIds.length === 0 || roleIds.length !== wantedRoles.length) return { ok: false };

      if (!(await inviterMayStillGrant(tx, inv.invitedBy, roleIds))) return { ok: false };

      const user = await findUserByEmail(tx, inv.email);
      let reactivate: string | null = null;
      if (user) {
        if (user.status !== "active") return { ok: false };
        const m = await findMembershipByUser(tx, user.id);
        if (m) {
          if (m.status !== "disabled") return { ok: false };
          reactivate = m.id;
        }
      }
      const needsCredentials = !user || user.emailVerifiedAt === null;
      let passwordHash: string | null = null;
      if (needsCredentials) {
        const errors: Record<string, string> = {};
        if (!data.name) errors.name = "Enter your name";
        if (!data.password) errors.password = "Choose a password";
        else {
          const policy = validatePasswordPolicy(data.password, { email: inv.email, name: data.name ?? "" });
          if (!policy.ok) errors.password = passwordPolicyMessage(policy.reason);
        }
        if (Object.keys(errors).length) throw fieldValidationError(errors);
        passwordHash = await hashPassword(data.password!);
      }

      if (!(await consumeInvitation(tx, tokenHash, at))) return { ok: false };

      let userId: string;
      if (user) {
        userId = user.id;
        if (needsCredentials) {
          const taken = await takeOverUnverifiedUser(tx, user.id, { name: data.name!, passwordHash: passwordHash! }, at);
          if (!taken) throw new TakeoverRace();
          await revokeUserSessions(tx, user.id, at);
          await invalidateUnusedTokens(tx, user.id, "verify", at);
          await invalidateUnusedTokens(tx, user.id, "reset", at);
        }
      } else {
        const u = await insertUserIfAbsent(tx, {
          email: inv.email,
          name: data.name!,
          passwordHash: passwordHash!,
          emailVerifiedAt: at,
        });
        // Lost a race with a concurrent signup: never touch the other account; fail (rolls back).
        if (!u.created) throw new TakeoverRace();
        userId = u.id;
      }

      let membershipId: string;
      if (reactivate) {
        await reactivateMembership(tx, reactivate, inv.invitedBy);
        membershipId = reactivate;
      } else {
        membershipId = await insertMembership(tx, {
          tenantId: parsed.tenantId,
          userId,
          invitedBy: inv.invitedBy,
        });
      }
      await attachRoles(tx, parsed.tenantId, membershipId, roleIds);

      const actor: AuditContext = {
        tenantId: parsed.tenantId,
        userId,
        ip: meta.ip,
        requestId: meta.requestId,
        actingAsSupport: false,
      };
      await recordAudit(tx, actor, {
        action: "invitation.accepted",
        entityType: "invitation",
        entityId: inv.id,
        after: { membershipId, roleIds, newUser: !user, accountTakenOver: !!user && needsCredentials },
      });
      if (inv.employeeId) {
        if (await linkEmployeeIfFree(tx, membershipId, inv.employeeId)) {
          await recordAudit(tx, actor, {
            action: "membership.employee_linked",
            entityType: "membership",
            entityId: membershipId,
            after: { employeeId: inv.employeeId, via: "invitation" },
          });
        } else {
          await recordAudit(tx, actor, {
            action: "invitation.link_skipped",
            entityType: "invitation",
            entityId: inv.id,
            after: { employeeId: inv.employeeId, membershipId },
          });
        }
      }
      return { ok: true, reactivatedId: reactivate ?? undefined };
    },
    db,
  ).catch((err) => {
    if (err instanceof TakeoverRace) return { ok: false } as { ok: boolean; reactivatedId?: string };
    throw err;
  });
  if (result.reactivatedId) invalidateMembershipCache(result.reactivatedId);
  return { ok: result.ok };
}

/** Internal: rolls the accept transaction back and maps to the generic failure. */
class TakeoverRace extends Error {}
