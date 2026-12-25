import { newId } from "@/lib/ids";
import { createSession } from "@/modules/core/auth/session";
import {
  membershipRoles,
  memberships,
  rolePermissions,
  roles,
  users,
} from "@/modules/core/db/schema";
import type { RequestContext } from "@/modules/core/tenancy/context";
import { ContextCache } from "@/modules/core/tenancy/contextCache";
import type { ContextEnricher } from "@/modules/core/tenancy/contextEnrichers";
import { registerContextEnricher } from "@/modules/core/tenancy/contextEnrichers";
import { hrmContextEnricher } from "@/modules/hrm/service/contextEnricher";
import { loadRequestContext } from "@/modules/core/tenancy/loadContext";
import { provisionTenant } from "@/modules/core/tenancy/provisioning";
import { asTenant, type TestDatabase } from "./db";

const meta = { ip: "10.0.0.7", requestId: "req-ctx" };

export async function mkUser(t: TestDatabase, label: string): Promise<string> {
  const id = newId();
  await t.migratorDb
    .insert(users)
    .values({ id, email: `${label}-${id}@x.test`, name: label });
  return id;
}

/** Provisions a tenant (owner = new user) and returns its ids. */
export async function provisionWithOwner(
  t: TestDatabase,
  name: string,
  planCode = "starter",
) {
  const ownerUserId = await mkUser(t, "owner");
  const r = await provisionTenant(t.appDb, {
    name,
    ownerUserId,
    planCode,
    ip: meta.ip,
  });
  return { ...r, ownerUserId };
}

/** Real session + loadRequestContext for `userId` in `tenantId` (fresh cache unless one is passed). */
export async function ctxFor(
  t: TestDatabase,
  userId: string,
  tenantId: string,
  cache: ContextCache = new ContextCache(),
  enrichers?: readonly ContextEnricher[],
): Promise<RequestContext> {
  if (!enrichers) registerContextEnricher(hrmContextEnricher); // real enrichment path, idempotent by name
  const { token } = await createSession(t.appDb, {
    userId,
    tenantId,
    kind: "tenant",
    ip: meta.ip,
    userAgent: "ua",
  });
  return loadRequestContext(t.appDb, token, meta, { cache, enrichers });
}

/** Adds an active member holding exactly `codes` (scope all) via a custom role; returns its ctx. */
export async function ctxWithPermissions(
  t: TestDatabase,
  tenantId: string,
  codes: string[],
): Promise<RequestContext> {
  const userId = await mkUser(t, "member");
  const membershipId = newId();
  const roleId = newId();
  await asTenant(t.migratorDb, tenantId, async (tx) => {
    await tx
      .insert(memberships)
      .values({ id: membershipId, tenantId, userId, status: "active" });
    await tx
      .insert(roles)
      .values({ id: roleId, tenantId, key: `r_${roleId}`, name: "custom" });
    for (const permissionCode of codes) {
      await tx
        .insert(rolePermissions)
        .values({ tenantId, roleId, permissionCode, scope: "all" });
    }
    await tx.insert(membershipRoles).values({ tenantId, membershipId, roleId });
  });
  return ctxFor(t, userId, tenantId);
}
