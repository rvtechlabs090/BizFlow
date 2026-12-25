import type { Scope } from "./context";

/** Upper bound on how stale a cached authorization bundle can be when nothing invalidates it. */
export const CONTEXT_CACHE_TTL_MS = 60_000;

export type ContextBundle = {
  employeeId?: string;
  departmentIds: readonly string[];
  branchIds: readonly string[];
  permissions: ReadonlyMap<string, Scope>;
  enabledModules: ReadonlySet<string>;
  subscriptionStatus: string | null;
};

type Entry = { tenantId: string; at: number; bundle: ContextBundle };

export const CONTEXT_CACHE_MAX_ENTRIES = 10_000;

/**
 * In-process cache of tenant-level authorization data, keyed by membership id.
 * Invalidation is per process: with several app instances, a change made on one is seen by the
 * others only after the TTL (documented limitation).
 */
export class ContextCache {
  private readonly entries = new Map<string, Entry>();
  private generation = 0;
  constructor(
    private readonly now: () => number = Date.now,
    private readonly maxEntries: number = CONTEXT_CACHE_MAX_ENTRIES,
  ) {}

  /** Bumped by every invalidation; capture before a DB load and pass to `set` to avoid caching stale data. */
  get epoch(): number {
    return this.generation;
  }

  get size(): number {
    return this.entries.size;
  }
  get(membershipId: string, tenantId: string): ContextBundle | undefined {
    const e = this.entries.get(membershipId);
    if (!e) return undefined;
    if (e.tenantId !== tenantId || this.now() - e.at >= CONTEXT_CACHE_TTL_MS) {
      this.entries.delete(membershipId);
      return undefined;
    }
    return e.bundle;
  }
  /** Stores a private frozen copy; skipped when an invalidation happened since `epoch` was read. */
  set(membershipId: string, tenantId: string, bundle: ContextBundle, epoch: number): void {
    if (epoch !== this.generation) return;
    const at = this.now();
    if (this.entries.size >= this.maxEntries) {
      for (const [k, e] of this.entries) {
        if (at - e.at >= CONTEXT_CACHE_TTL_MS) this.entries.delete(k);
      }
      while (this.entries.size >= this.maxEntries) {
        const oldest = this.entries.keys().next().value;
        if (oldest === undefined) break;
        this.entries.delete(oldest);
      }
    }
    this.entries.delete(membershipId);
    this.entries.set(membershipId, {
      tenantId,
      at,
      bundle: Object.freeze({
        employeeId: bundle.employeeId,
        departmentIds: Object.freeze([...bundle.departmentIds]),
        branchIds: Object.freeze([...bundle.branchIds]),
        permissions: new Map(bundle.permissions),
        enabledModules: new Set(bundle.enabledModules),
        subscriptionStatus: bundle.subscriptionStatus,
      }),
    });
  }
  invalidateMembership(membershipId: string): void {
    this.generation++;
    this.entries.delete(membershipId);
  }
  invalidateTenant(tenantId: string): void {
    this.generation++;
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
