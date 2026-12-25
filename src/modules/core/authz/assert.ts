import { ForbiddenError } from "@/lib/errors";
import type { RequestContext, Scope } from "../tenancy/context";

/** Returns the effective (widest) scope for `code` or throws `ForbiddenError('PERMISSION_DENIED')`. */
export function assertPermission(ctx: RequestContext, code: string): Scope {
  const scope = ctx.permissions.get(code);
  if (!scope) throw new ForbiddenError("PERMISSION_DENIED", "Permission denied");
  return scope;
}

/**
 * Throws `ForbiddenError('MODULE_DISABLED')` unless the module is enabled for the tenant.
 * `ctx.enabledModules` already excludes modules whose dependencies are disabled (see loadRequestContext).
 */
export function assertModule(ctx: RequestContext, moduleCode: string): void {
  if (!ctx.enabledModules.has(moduleCode)) {
    throw new ForbiddenError("MODULE_DISABLED", "Module is not enabled");
  }
}
