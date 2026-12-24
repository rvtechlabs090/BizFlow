import { NotFoundError } from "@/lib/errors";
import { getAppDb, type Db } from "../db/client";
import { assertPermission } from "../authz/assert";
import { listUserMemberships } from "../auth/repo/authRepo";
import type { RequestContext } from "./context";
import {
  countActiveMembers,
  findLatestSubscription,
  findTenantName,
  findUserDisplay,
  listModuleNames,
  listRecentAudit,
} from "./repo/dashboardRepo";
import { withTenant } from "./withTenant";

export const RECENT_AUDIT_LIMIT = 10;

export type DashboardSummary = {
  memberCount: number;
  enabledModules: { code: string; name: string }[];
  plan: { code: string; name: string } | null;
  subscription: { status: string; trialEndsAt: Date | null; periodEnd: Date | null } | null;
  /** null when the caller lacks `core.audit.read` (audit is not leaked to dashboard-only users). */
  recentAudit: { action: string; actorName: string | null; at: Date }[] | null;
};

/**
 * Real data for the dashboard. Needs `core.dashboard.read`. Recent audit (last 10; action, actor
 * name, timestamp only) is included only for callers who also hold `core.audit.read`.
 */
export async function getDashboardSummary(
  ctx: RequestContext,
  db: Db = getAppDb(),
): Promise<DashboardSummary> {
  assertPermission(ctx, "core.dashboard.read");
  const withAudit = ctx.permissions.has("core.audit.read");
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      // Sequential: one transaction client cannot run concurrent queries.
      const memberCount = await countActiveMembers(tx);
      const names = await listModuleNames(tx);
      const sub = await findLatestSubscription(tx);
      const audit = withAudit ? await listRecentAudit(tx, RECENT_AUDIT_LIMIT) : null;
      return {
        memberCount,
        enabledModules: names.filter((m) => ctx.enabledModules.has(m.code)),
        plan: sub ? { code: sub.planCode, name: sub.planName } : null,
        subscription: sub
          ? { status: sub.status, trialEndsAt: sub.trialEndsAt, periodEnd: sub.periodEnd }
          : null,
        recentAudit: audit,
      };
    },
    db,
  );
}

export type ShellInfo = { userName: string; userEmail: string; tenantName: string };

/** Identity strings for the app shell (the caller's own name/email and their active business name). */
export async function getShellInfo(ctx: RequestContext, db: Db = getAppDb()): Promise<ShellInfo> {
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const user = await findUserDisplay(tx, ctx.userId);
      const tenantName = await findTenantName(tx, ctx.tenantId);
      if (!user || !tenantName) throw new NotFoundError();
      return { userName: user.name, userEmail: user.email, tenantName };
    },
    db,
  );
}

export type Workspace = { tenantId: string; tenantName: string; active: boolean };

/** The caller's usable workspaces (active membership in an active business) for the switcher. */
export async function listMyWorkspaces(
  ctx: RequestContext,
  db: Db = getAppDb(),
): Promise<Workspace[]> {
  // userId is ctx-derived (session), never request input.
  const ms = await listUserMemberships(db, ctx.userId);
  return ms
    .filter((m) => m.status === "active" && m.tenantStatus === "active")
    .map((m) => ({
      tenantId: m.tenantId,
      tenantName: m.tenantName,
      active: m.tenantId === ctx.tenantId,
    }));
}
