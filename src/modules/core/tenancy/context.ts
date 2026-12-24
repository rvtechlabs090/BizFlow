/** Data scope of a permission grant, narrowest to widest. */
export type Scope = "own" | "department" | "branch" | "all";

/** Per-request identity and authorization context. `tenantId` comes only from the session's active membership. */
export type RequestContext = {
  userId: string;
  tenantId: string;
  membershipId: string;
  employeeId?: string;
  permissions: ReadonlyMap<string, Scope>;
  actingAsSupport: boolean;
  requestId: string;
  ip: string;
};
