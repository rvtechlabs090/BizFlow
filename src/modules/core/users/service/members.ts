import { z } from "zod";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { getAppDb, type Db, type Tx } from "../../db/client";
import { recordAudit } from "../../audit/audit";
import { assertPermission } from "../../authz/assert";
import type { RequestContext } from "../../tenancy/context";
import { invalidateMembershipCache } from "../../tenancy/contextCache";
import { withTenant } from "../../tenancy/withTenant";
import { advisoryLock } from "../repo/lockRepo";
import {
  countOtherActiveOwners,
  findMembership,
  findOwnerRoleId,
  listMembershipRoleIds,
  pageMembers,
  replaceMembershipRoles,
  rolesForMemberships,
  setMembershipStatus,
} from "../repo/memberRepo";
import { expirePendingByInviter } from "../repo/invitationRepo";
import { listMembersSchema, MAX_PAGE_SIZE, memberRolesSchema, parseOrThrow } from "../validation/schemas";
import { assertCanGrantRoles, callerIsOwner, requireTenantRoles } from "./shared";

export type Member = {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  status: string;
  roles: { id: string; name: string }[];
  createdAt: Date;
};

/**
 * Server-side paginated member list (needs `core.user.read`). `page` is clamped to >= 1 and
 * `pageSize` to 1..100. Search matches name or email case-insensitively, `%`/`_` literally.
 * Stable order: (created_at, id). A scope narrower than `all` sees only the caller's own membership.
 */
export async function listMembers(
  ctx: RequestContext,
  q: { page: number; pageSize: number; search?: string },
  db: Db = getAppDb(),
): Promise<{ rows: Member[]; total: number }> {
  const scope = assertPermission(ctx, "core.user.read");
  const parsed = parseOrThrow(listMembersSchema, q);
  const pageSize = Math.min(Math.max(parsed.pageSize, 1), MAX_PAGE_SIZE);
  const page = Math.max(parsed.page, 1);
  const search = parsed.search?.trim() || undefined;
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const { rows, total } = await pageMembers(tx, {
        search,
        onlyMembershipId: scope === "all" ? undefined : ctx.membershipId,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      const roles = await rolesForMemberships(tx, rows.map((r) => r.membershipId));
      return {
        total,
        rows: rows.map((r) => ({ ...r, roles: roles.get(r.membershipId) ?? [] })),
      };
    },
    db,
  );
}

const idSchema = z.uuid();

async function loadTarget(tx: Tx, membershipId: string) {
  const id = idSchema.safeParse(membershipId);
  const m = id.success ? await findMembership(tx, id.data) : null;
  if (!m) throw new NotFoundError("Member not found");
  return m;
}

/**
 * Last-owner rule: after the change, at least one OTHER active membership must still hold the
 * Owner role. Callers hold the tenant's owner advisory lock, so concurrent changes serialize and
 * each re-reads committed state.
 */
async function assertOwnerRemains(tx: Tx, target: { id: string; status: string }, ownerRoleId: string | null) {
  if (!ownerRoleId || target.status !== "active") return;
  const currentRoles = await listMembershipRoleIds(tx, target.id);
  if (!currentRoles.includes(ownerRoleId)) return;
  if ((await countOtherActiveOwners(tx, target.id)) === 0) {
    throw new ConflictError("LAST_OWNER", "A business must keep at least one active Owner");
  }
}

/**
 * Replaces a member's roles (needs `core.user.manage`).
 * Rank rules: roles being ADDED must be covered by the caller's own permissions
 * (GRANT_EXCEEDS_OWN_PERMISSIONS); changing your own roles needs `core.role.manage`
 * (SELF_ROLE_CHANGE); changing whether the member holds Owner needs `core.role.manage`, and touching
 * a member who currently holds Owner requires the caller to be an Owner (OWNER_ROLE_RESTRICTED).
 * Never leaves the tenant without an active Owner (ConflictError LAST_OWNER).
 * Unknown/other-tenant membership: 404.
 */
export async function setMemberRoles(
  ctx: RequestContext,
  membershipId: string,
  roleIds: string[],
  db: Db = getAppDb(),
): Promise<void> {
  assertPermission(ctx, "core.user.manage");
  const data = parseOrThrow(memberRolesSchema, { roleIds });
  const targetId = await withTenant(
    ctx.tenantId,
    async (tx) => {
      const target0 = await loadTarget(tx, membershipId);
      if (target0.id === ctx.membershipId && !ctx.permissions.has("core.role.manage")) {
        throw new ForbiddenError("SELF_ROLE_CHANGE", "You cannot change your own roles");
      }
      const wanted = await requireTenantRoles(tx, data.roleIds);
      const ownerRoleId = await findOwnerRoleId(tx);
      await advisoryLock(tx, `owners:${ctx.tenantId}`);
      // Re-read under the lock: status/roles may have changed while waiting.
      const target = (await findMembership(tx, target0.id)) ?? target0;
      const before = await listMembershipRoleIds(tx, target.id);
      const after = wanted.map((r) => r.id).sort();
      const hadOwner = !!ownerRoleId && before.includes(ownerRoleId);
      const willHaveOwner = !!ownerRoleId && after.includes(ownerRoleId);
      if (hadOwner && !(await callerIsOwner(tx, ctx, ownerRoleId))) {
        throw new ForbiddenError("OWNER_ROLE_RESTRICTED", "Only an Owner can change an Owner");
      }
      if (hadOwner !== willHaveOwner) {
        if (!ctx.permissions.has("core.role.manage")) {
          throw new ForbiddenError("OWNER_ROLE_RESTRICTED", "Only role managers can change the Owner role");
        }
        if (hadOwner) await assertOwnerRemains(tx, target, ownerRoleId);
      }
      const added = after.filter((id) => !before.includes(id));
      await assertCanGrantRoles(tx, ctx, added);
      await replaceMembershipRoles(tx, ctx.tenantId, target.id, after);
      await recordAudit(tx, ctx, {
        action: "member.roles_changed",
        entityType: "membership",
        entityId: target.id,
        before: { roleIds: before },
        after: { roleIds: after },
      });
      return target.id;
    },
    db,
  );
  invalidateMembershipCache(targetId);
}

/**
 * Disables a membership (needs `core.user.manage`); the member's next request fails because
 * membership status is read fresh, and the permission cache entry is dropped. Disabling a member
 * who holds Owner requires the caller to be an Owner (OWNER_ROLE_RESTRICTED) and never removes the
 * last active Owner (LAST_OWNER). Disabling an already-disabled member is a no-op. Pending invitations the member sent are expired
 * in the same transaction (audited as `invitation.revoked_on_offboarding`, count only).
 */
export async function disableMember(
  ctx: RequestContext,
  membershipId: string,
  db: Db = getAppDb(),
): Promise<void> {
  assertPermission(ctx, "core.user.manage");
  const at = new Date();
  const targetId = await withTenant(
    ctx.tenantId,
    async (tx) => {
      const target0 = await loadTarget(tx, membershipId);
      const ownerRoleId = await findOwnerRoleId(tx);
      await advisoryLock(tx, `owners:${ctx.tenantId}`);
      const target = (await findMembership(tx, target0.id)) ?? target0;
      if (target.status === "disabled") return target.id;
      const holdsOwner = !!ownerRoleId && (await listMembershipRoleIds(tx, target.id)).includes(ownerRoleId);
      if (holdsOwner && !(await callerIsOwner(tx, ctx, ownerRoleId))) {
        throw new ForbiddenError("OWNER_ROLE_RESTRICTED", "Only an Owner can disable an Owner");
      }
      await assertOwnerRemains(tx, target, ownerRoleId);
      await setMembershipStatus(tx, target.id, "disabled");
      await recordAudit(tx, ctx, {
        action: "member.disabled",
        entityType: "membership",
        entityId: target.id,
        before: { status: target.status },
        after: { status: "disabled" },
      });
      // Offboarding: the member's outstanding invitations must not outlive them.
      const expired = await expirePendingByInviter(tx, target.userId, at);
      if (expired > 0) {
        await recordAudit(tx, ctx, {
          action: "invitation.revoked_on_offboarding",
          entityType: "membership",
          entityId: target.id,
          after: { count: expired },
        });
      }
      return target.id;
    },
    db,
  );
  invalidateMembershipCache(targetId);
}
