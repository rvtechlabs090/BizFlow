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
import { listMembersSchema, MAX_PAGE_SIZE, memberRolesSchema, parseOrThrow } from "../validation/schemas";
import { requireTenantRoles } from "./shared";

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
 * Replaces a member's roles (needs `core.user.manage`). Changing whether the member holds the
 * Owner role additionally needs `core.role.manage` (OWNER_ROLE_RESTRICTED), and may never leave the
 * tenant without an active Owner (ConflictError LAST_OWNER). Unknown/other-tenant membership: 404.
 */
export async function setMemberRoles(
  ctx: RequestContext,
  membershipId: string,
  roleIds: string[],
  db: Db = getAppDb(),
): Promise<void> {
  assertPermission(ctx, "core.user.manage");
  const data = parseOrThrow(memberRolesSchema, { roleIds });
  await withTenant(
    ctx.tenantId,
    async (tx) => {
      const target = await loadTarget(tx, membershipId);
      const wanted = await requireTenantRoles(tx, data.roleIds);
      const ownerRoleId = await findOwnerRoleId(tx);
      await advisoryLock(tx, `owners:${ctx.tenantId}`);
      const before = await listMembershipRoleIds(tx, target.id);
      const after = wanted.map((r) => r.id).sort();
      const hadOwner = !!ownerRoleId && before.includes(ownerRoleId);
      const willHaveOwner = !!ownerRoleId && after.includes(ownerRoleId);
      if (hadOwner !== willHaveOwner) {
        if (!ctx.permissions.has("core.role.manage")) {
          throw new ForbiddenError("OWNER_ROLE_RESTRICTED", "Only role managers can change the Owner role");
        }
        if (hadOwner) await assertOwnerRemains(tx, target, ownerRoleId);
      }
      await replaceMembershipRoles(tx, ctx.tenantId, target.id, after);
      await recordAudit(tx, ctx, {
        action: "member.roles_changed",
        entityType: "membership",
        entityId: target.id,
        before: { roleIds: before },
        after: { roleIds: after },
      });
    },
    db,
  );
  invalidateMembershipCache(membershipId);
}

/**
 * Disables a membership (needs `core.user.manage`); the member's next request fails because
 * membership status is read fresh, and the permission cache entry is dropped. Refuses to disable
 * the last active Owner (LAST_OWNER). Disabling an already-disabled member is a no-op.
 */
export async function disableMember(
  ctx: RequestContext,
  membershipId: string,
  db: Db = getAppDb(),
): Promise<void> {
  assertPermission(ctx, "core.user.manage");
  await withTenant(
    ctx.tenantId,
    async (tx) => {
      const target0 = await loadTarget(tx, membershipId);
      const ownerRoleId = await findOwnerRoleId(tx);
      await advisoryLock(tx, `owners:${ctx.tenantId}`);
      const target = (await findMembership(tx, target0.id)) ?? target0;
      if (target.status === "disabled") return;
      await assertOwnerRemains(tx, target, ownerRoleId);
      await setMembershipStatus(tx, target.id, "disabled");
      await recordAudit(tx, ctx, {
        action: "member.disabled",
        entityType: "membership",
        entityId: target.id,
        before: { status: target.status },
        after: { status: "disabled" },
      });
    },
    db,
  );
  invalidateMembershipCache(membershipId);
}
