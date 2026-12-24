import { z } from "zod";
import { NotFoundError, ValidationError } from "@/lib/errors";
import type { Db } from "../db/client";
import { setTenantStatus } from "./repo/contextRepo";
import { defaultContextCache, invalidateTenantCache, type ContextCache } from "./contextCache";

const statusSchema = z.enum(["active", "suspended", "closed"]);

/**
 * Changes a tenant's lifecycle status and busts the context cache so the change applies to the
 * very next request. No authorization or audit here: the platform layer (Task 13) wraps this.
 * Throws ValidationError for an unknown status and NotFoundError for an unknown tenant.
 */
export async function updateTenantStatus(
  db: Db,
  tenantId: string,
  status: "active" | "suspended" | "closed",
  cache: ContextCache = defaultContextCache,
): Promise<void> {
  const parsed = statusSchema.safeParse(status);
  if (!parsed.success) throw new ValidationError({ status: ["Invalid tenant status"] });
  const id = z.uuid().safeParse(tenantId);
  if (!id.success) throw new NotFoundError("Tenant not found");
  const n = await setTenantStatus(db, id.data, parsed.data);
  if (n === 0) throw new NotFoundError("Tenant not found");
  invalidateTenantCache(id.data, cache);
}
