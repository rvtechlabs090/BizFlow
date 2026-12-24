import type { Scope } from "./context";

/** Upper bound on how stale a cached authorization bundle can be when nothing invalidates it. */
export const CONTEXT_CACHE_TTL_MS = 60_000;

export type ContextBundle = {
  employeeId?: string;
  permissions: ReadonlyMap<string, Scope>;
  enabledModules: ReadonlySet<string>;
  subscriptionStatus: string | null;
};

type Entry = { tenantId: string; at: number; bundle: ContextBundle };

/** In-process cache of tenant-level authorization data, keyed by membership id. */
export class ContextCache {
  private readonly entries = new Map<string, Entry>();
  constructor(private readonly now: () => number = Date.now) {}

  get size(): number {
    return this.entries.size;
  }
  get(membershipId: string): ContextBundle | undefined {
    const e = this.entries.get(membershipId);
    if (!e) return undefined;
    if (this.now() - e.at >= CONTEXT_CACHE_TTL_MS) {
      this.entries.delete(membershipId);
      return undefined;
    }
    return e.bundle;
  }
  set(membershipId: string, tenantId: string, bundle: ContextBundle): void {
    this.entries.set(membershipId, { tenantId, at: this.now(), bundle });
  }
  invalidateMembership(membershipId: string): void {
    this.entries.delete(membershipId);
  }
  invalidateTenant(tenantId: string): void {
    for (const [k, e] of this.entries) if (e.tenantId === tenantId) this.entries.delete(k);
  }
}

/** Process-wide cache used when callers do not inject one. */
export const defaultContextCache = new ContextCache();

export function invalidateTenantCache(
  tenantId: string,
  cache: ContextCache = defaultContextCache,
): void {
  cache.invalidateTenant(tenantId);
}

export function invalidateMembershipCache(
  membershipId: string,
  cache: ContextCache = defaultContextCache,
): void {
  cache.invalidateMembership(membershipId);
}
