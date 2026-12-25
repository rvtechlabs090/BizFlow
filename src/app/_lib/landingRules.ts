import { ForbiddenError, UnauthenticatedError } from "@/lib/errors";

export type ContextFailure = "unauthenticated" | "inactive" | "no-tenant";

/** Classifies a `loadRequestContext` error; null means "not a routing outcome, rethrow". */
export function classifyContextFailure(err: unknown): ContextFailure | null {
  if (err instanceof UnauthenticatedError) return "unauthenticated";
  if (err instanceof ForbiddenError) {
    if (err.code === "TENANT_INACTIVE" || err.code === "SUBSCRIPTION_INACTIVE") return "inactive";
    if (err.code === "NO_ACTIVE_TENANT" || err.code === "NO_MEMBERSHIP") return "no-tenant";
  }
  return null;
}

/** Where an already-authenticated visitor of /login or /register belongs. */
export function postAuthDestination(info: {
  activeTenantId: string | null;
  workspaces: { tenantId: string }[];
}): "/onboarding" | "/select-workspace" | "/dashboard" {
  if (info.workspaces.length === 0) return "/onboarding";
  if (info.workspaces.length > 1 && info.activeTenantId === null) return "/select-workspace";
  return "/dashboard";
}
