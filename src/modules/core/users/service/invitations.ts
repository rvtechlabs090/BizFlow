import { z } from "zod";
import { env } from "@/lib/env";
import { ConflictError, ForbiddenError } from "@/lib/errors";
import { getAppDb, type Db } from "../../db/client";
import { recordAudit, type AuditContext } from "../../audit/audit";
import { assertPermission } from "../../authz/assert";
import type { RequestContext } from "../../tenancy/context";
import { withTenant } from "../../tenancy/withTenant";
import { sendDetached } from "../../auth/mailDispatch";
import type { Mailer } from "../../auth/mailer";
import { hashPassword, validatePasswordPolicy } from "../../auth/password";
import { generateToken, hashToken } from "../../auth/tokens";
import { passwordPolicyMessage } from "../../auth/validation";
import { advisoryLock } from "../repo/lockRepo";
import {
  attachRoles,
  consumeInvitation,
  countSeatsInUse,
  findMailContext,
  findMaxUsers,
  findMembershipByUser,
  findUserByEmail,
  insertInvitation,
  insertMembership,
  insertUserIfAbsent,
  peekPending,
  reactivateMembership,
  revokePending,
} from "../repo/invitationRepo";
import { findRolesByIds } from "../repo/roleRepo";
import { invitationEmail } from "../mailTemplates";
import { acceptSchema, fieldValidationError, inviteSchema, parseOrThrow } from "../validation/schemas";
import { isOwnerRole, requireTenantRoles } from "./shared";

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
  input: { email: string; roleIds: string[] },
  db: Db = getAppDb(),
  now: () => Date = () => new Date(),
): Promise<{ invitationId: string }> {
  assertPermission(ctx, "core.user.invite");
  const data = parseOrThrow(inviteSchema, input);
  const at = now();

  const out = await withTenant(
    ctx.tenantId,
    async (tx) => {
      const roles = await requireTenantRoles(tx, data.roleIds);
      if (roles.some(isOwnerRole) && !ctx.permissions.has("core.role.manage")) {
        throw new ForbiddenError("OWNER_ROLE_RESTRICTED", "Only role managers can assign the Owner role");
      }
      await advisoryLock(tx, `invite:${ctx.tenantId}`);

      const user = await findUserByEmail(tx, data.email);
      if (user) {
        const m = await findMembershipByUser(tx, user.id);
        if (m && m.status === "active") {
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
      });
      await recordAudit(tx, ctx, {
        action: "invitation_sent",
        entityType: "invitation",
        entityId: invitationId,
        after: { email: data.email, roleIds: roles.map((r) => r.id) },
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
 * prefix, user disabled or already a member) returns the identical `{ ok: false }`.
 *
 * The tenant id prefix is the ONE client-supplied tenant id in the system: it only opens the RLS
 * scope; authentication is the secret's hash, so a wrong prefix finds nothing.
 * New email: name and a policy-compliant password are required (ValidationError BEFORE the token is
 * consumed); the user is created active with a verified email. Existing user: membership only,
 * their password and name are never touched. Single transaction; the token is consumed atomically.
 */
export async function acceptInvitation(
  db: Db,
  input: { token: string; name?: string; password?: string },
  now: () => Date = () => new Date(),
): Promise<{ ok: boolean }> {
  const parsed = parseToken(input?.token);
  if (!parsed) return { ok: false };
  const data = parseOrThrow(acceptSchema, { name: input.name, password: input.password });
  const at = now();
  const tokenHash = hashToken(parsed.secret);

  return withTenant(
    parsed.tenantId,
    async (tx): Promise<{ ok: boolean }> => {
      const inv = await peekPending(tx, tokenHash, at);
      if (!inv) return { ok: false };

      const user = await findUserByEmail(tx, inv.email);
      let reactivate: string | null = null;
      let passwordHash: string | null = null;
      if (user) {
        if (user.status !== "active") return { ok: false };
        const m = await findMembershipByUser(tx, user.id);
        if (m) {
          if (m.status !== "disabled") return { ok: false };
          reactivate = m.id;
        }
      } else {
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
      if (user) userId = user.id;
      else {
        const u = await insertUserIfAbsent(tx, {
          email: inv.email,
          name: data.name!,
          passwordHash: passwordHash!,
          emailVerifiedAt: at,
        });
        // Lost a race with a concurrent signup: attach only; never touch the other account.
        userId = u.id;
        if (!u.created) {
          const m = await findMembershipByUser(tx, userId);
          if (m) return { ok: false };
        }
      }

      const roleIds = (await findRolesByIds(tx, inv.roleIds)).map((r) => r.id);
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
        ip: "",
        requestId: "",
        actingAsSupport: false,
      };
      await recordAudit(tx, actor, {
        action: "invitation.accepted",
        entityType: "invitation",
        entityId: inv.id,
        after: { membershipId, roleIds, newUser: !user },
      });
      return { ok: true };
    },
    db,
  );
}
