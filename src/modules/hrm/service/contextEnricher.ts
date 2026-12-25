import type { ContextEnricher } from "@/modules/core";
import { departmentScopeForEmployee } from "../repo/scopeRepo";

/**
 * Supplies `departmentIds` / `branchIds` to the request context [P2]. Runs in the tenant
 * transaction that loads the permission bundle; the result is cached with it (department, head
 * and employee mutations invalidate the tenant cache).
 */
export const hrmContextEnricher: ContextEnricher = {
  name: "hrm",
  async load(tx, { employeeId }) {
    if (!employeeId) return {};
    const { departmentIds, branchId } = await departmentScopeForEmployee(tx, employeeId);
    return { departmentIds, branchIds: branchId ? [branchId] : [] };
  },
};
