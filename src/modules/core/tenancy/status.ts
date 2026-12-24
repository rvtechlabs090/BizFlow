import type { Db } from "../db/client";
import { setTenantStatus } from "./repo/contextRepo";
import { defaultContextCache, invalidateTenantCache, type ContextCache } from "./contextCache";

/**
 * Changes a tenant's lifecycle status and busts the context cache so the change applies to the
 * very next request. No authorization or audit here: the platform layer (Task 13) wraps this.
 */
export async function updateTenantStatus(
  db: Db,
  tenantId: string,
  status: "active" | "suspended" | "closed",
  cache: ContextCache = defaultContextCache,
): Promise<void> {
  await setTenantStatus(db, tenantId, status);
  invalidateTenantCache(tenantId, cache);
}
