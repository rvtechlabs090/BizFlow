import type { ContextEnricher } from "@/modules/core";
import { departmentScopeForEmployee, employeeHasExited } from "../repo/scopeRepo";

/**
 * Supplies `departmentIds` / `branchIds` to the request context [P2]. Runs in the tenant
 * transaction that loads the permission bundle; the result is cached with it (department, head
 * and employee mutations invalidate the tenant cache). An employee who has exited (their login is
 * deliberately not disabled, P4) gets no department/branch scope; `own` scope keeps working because
 * it follows `employeeId`, not these lists.
 */
export const hrmContextEnricher: ContextEnricher = {
  name: "hrm",
  async load(tx, { employeeId }) {
    if (!employeeId) return {};
    if (await employeeHasExited(tx, employeeId)) return {};
    const { departmentIds, branchId } = await departmentScopeForEmployee(tx, employeeId);
    return { departmentIds, branchIds: branchId ? [branchId] : [] };
  },
};
