import type { Scope } from "../tenancy/context";
import { widestScope } from "./scope";

/** Folds grants from all of a member's roles into one map, keeping the widest scope per code. */
export function mergePermissions(
  grants: Iterable<{ code: string; scope: Scope }>,
): Map<string, Scope> {
  const out = new Map<string, Scope>();
  for (const g of grants) {
    const prev = out.get(g.code);
    out.set(g.code, prev ? widestScope(prev, g.scope) : g.scope);
  }
  return out;
}

/**
 * Modules that count as enabled: enabled in `tenant_modules` AND with every `depends_on` module
 * also (transitively) enabled. `core` is always enabled.
 */
export function effectiveModules(
  enabled: Iterable<string>,
  dependsOn: ReadonlyMap<string, readonly string[]>,
): Set<string> {
  const set = new Set(enabled);
  set.add("core");
  let changed = true;
  while (changed) {
    changed = false;
    for (const m of [...set]) {
      if ((dependsOn.get(m) ?? []).some((d) => !set.has(d))) {
        set.delete(m);
        changed = true;
      }
    }
  }
  return set;
}
