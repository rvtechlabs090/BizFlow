/** Data scope of a permission grant, narrowest to widest. */
export type Scope = "own" | "department" | "branch" | "all";

/** Per-request identity and authorization context. `tenantId` comes only from the session's active membership. */
export type RequestContext = {
  userId: string;
  tenantId: string;
  membershipId: string;
  employeeId?: string;
  permissions: ReadonlyMap<string, Scope>;
  /** Modules enabled for the tenant whose whole dependency chain is also enabled (`core` always). */
  enabledModules: ReadonlySet<string>;
  /** Department ids the member may see at `department` scope (Phase 2+; undefined/empty = none). */
  departmentIds?: readonly string[];
  /** Branch ids the member may see at `branch` scope (Phase 2+; undefined/empty = none). */
  branchIds?: readonly string[];
  actingAsSupport: boolean;
  requestId: string;
  ip: string;
};
