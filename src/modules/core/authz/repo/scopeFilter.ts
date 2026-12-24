import { eq, inArray, sql, type Column, type SQL } from "drizzle-orm";
import type { RequestContext } from "../../tenancy/context";

export type ScopeColumns = {
  employeeId?: Column;
  departmentId?: Column;
  branchId?: Column;
};

const nothing = (): SQL => sql`false`;

/**
 * Row filter for the member's effective scope on `code`: undefined for `all` (no restriction);
 * otherwise a predicate on the given columns. Anything not provable (permission not held, missing
 * column, no employee/department/branch ids) fails closed with `false`.
 */
export function scopeFilterFor(
  ctx: RequestContext,
  code: string,
  cols: ScopeColumns,
): SQL | undefined {
  const scope = ctx.permissions.get(code);
  switch (scope) {
    case "all":
      return undefined;
    case "own":
      return cols.employeeId && ctx.employeeId ? eq(cols.employeeId, ctx.employeeId) : nothing();
    case "department":
      return cols.departmentId && ctx.departmentIds?.length
        ? inArray(cols.departmentId, [...ctx.departmentIds])
        : nothing();
    case "branch":
      return cols.branchId && ctx.branchIds?.length
        ? inArray(cols.branchId, [...ctx.branchIds])
        : nothing();
    default:
      return nothing();
  }
}
