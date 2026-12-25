import { ForbiddenError, UnauthenticatedError } from "@/lib/errors";
import type { Db } from "../db/client";
import { listUserMemberships } from "../auth/repo/authRepo";
import { resolveSession } from "../auth/session";
import { effectiveModules, mergePermissions } from "../authz/permissions";
import type { RequestContext } from "./context";
import { listContextEnrichers, type ContextEnricher } from "./contextEnrichers";
import { defaultContextCache, type ContextBundle, type ContextCache } from "./contextCache";
import {
  findLatestSubscriptionStatus,
  findMembershipEmployeeId,
  listEnabledModuleCodes,
  listMembershipGrants,
  listModuleDependencies,
} from "./repo/contextRepo";
import { withTenant } from "./withTenant";

const LIVE_SUBSCRIPTION = new Set(["trial", "active", "grace"]);

/**
 * Builds the RequestContext for a request from its session cookie value.
 *
 * Fresh on EVERY request (never cached): the session, the user's membership status and the tenant
 * status (one cross-tenant `list_user_memberships` lookup). Cached per membership for at most
 * CONTEXT_CACHE_TTL_MS: permissions, enabled modules, employee id and subscription status.
 * Code paths that change those must call invalidateTenantCache/invalidateMembershipCache; if one
 * forgets, staleness is bounded by the TTL (documented limitation).
 *
 * Errors: UnauthenticatedError; ForbiddenError codes NO_ACTIVE_TENANT, NO_MEMBERSHIP,
 * TENANT_INACTIVE (tenant not active) and SUBSCRIPTION_INACTIVE (subscription not trial|active|grace).
 */
export async function loadRequestContext(
  db: Db,
  sessionToken: string | undefined,
  meta: { ip: string; requestId: string },
  opts: { cache?: ContextCache; enrichers?: readonly ContextEnricher[] } = {},
): Promise<RequestContext> {
  if (!sessionToken) throw new UnauthenticatedError();
  const cache = opts.cache ?? defaultContextCache;
  const enrichers = opts.enrichers ?? listContextEnrichers();
  const session = await resolveSession(db, sessionToken);
  if (!session) throw new UnauthenticatedError();
  const tenantId = session.activeTenantId;
  if (!tenantId) throw new ForbiddenError("NO_ACTIVE_TENANT", "No active business selected");

  // userId is session-derived, never request input.
  const ms = await listUserMemberships(db, session.userId);
  const m = ms.find((x) => x.tenantId === tenantId);
  if (!m) throw new ForbiddenError("NO_MEMBERSHIP", "No access to this business");
  if (m.tenantStatus !== "active") throw new ForbiddenError("TENANT_INACTIVE", "Business is not active");
  if (m.status !== "active") throw new ForbiddenError("NO_MEMBERSHIP", "No access to this business");

  let bundle = cache.get(m.membershipId, tenantId);
  if (!bundle) {
    const epoch = cache.epoch;
    bundle = await withTenant(
      tenantId,
      async (tx): Promise<ContextBundle> => {
        const member = await findMembershipEmployeeId(tx, m.membershipId);
        if (!member) throw new ForbiddenError("NO_MEMBERSHIP", "No access to this business");
        // Sequential: one transaction client cannot run concurrent queries.
        const grants = await listMembershipGrants(tx, m.membershipId);
        const enabled = await listEnabledModuleCodes(tx);
        const deps = await listModuleDependencies(tx);
        const subscriptionStatus = await findLatestSubscriptionStatus(tx);
        // Enrichers also run sequentially on the same tx; a throw fails the load (fail closed).
        const departmentIds = new Set<string>();
        const branchIds = new Set<string>();
        for (const e of enrichers) {
          const r = await e.load(tx, { membershipId: m.membershipId, employeeId: member.employeeId });
          for (const d of r.departmentIds ?? []) departmentIds.add(d);
          for (const b of r.branchIds ?? []) branchIds.add(b);
        }
        return {
          employeeId: member.employeeId,
          departmentIds: [...departmentIds],
          branchIds: [...branchIds],
          permissions: mergePermissions(grants),
          enabledModules: effectiveModules(enabled, deps),
          subscriptionStatus,
        };
      },
      db,
    );
    cache.set(m.membershipId, tenantId, bundle, epoch);
  }
  if (!bundle.subscriptionStatus || !LIVE_SUBSCRIPTION.has(bundle.subscriptionStatus)) {
    throw new ForbiddenError("SUBSCRIPTION_INACTIVE", "Subscription is not active");
  }

  return {
    userId: session.userId,
    tenantId,
    membershipId: m.membershipId,
    employeeId: bundle.employeeId,
    departmentIds: [...bundle.departmentIds],
    branchIds: [...bundle.branchIds],
    // Per-request copies: callers (even via casts) cannot mutate the cached bundle.
    permissions: new Map(bundle.permissions),
    enabledModules: new Set(bundle.enabledModules),
    actingAsSupport: false,
    requestId: meta.requestId,
    ip: meta.ip,
  };
}
