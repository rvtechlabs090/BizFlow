import { sql } from "drizzle-orm";
import type { Tx } from "@/modules/core";

/**
 * Departments an employee's `department` scope covers: their own department, the departments they
 * head, and every descendant of those (recursive CTE; UNION de-duplicates and ends on cycles).
 * Tenant-scoped by RLS: call inside the tenant transaction.
 */
export async function departmentScopeForEmployee(
  tx: Tx,
  employeeId: string,
): Promise<{ departmentIds: string[]; branchId: string | null }> {
  const rows = await tx.execute<{ id: string }>(sql`
    with recursive seed as (
      select department_id as id from employees where id = ${employeeId} and department_id is not null
      union
      select id from departments where head_employee_id = ${employeeId}
    ), tree as (
      select id from seed
      union
      select d.id from departments d join tree on d.parent_id = tree.id
    )
    select id from tree`);
  const emp = await tx.execute<{ branch_id: string | null }>(
    sql`select branch_id from employees where id = ${employeeId}`,
  );
  return {
    departmentIds: rows.rows.map((r) => r.id),
    branchId: emp.rows[0]?.branch_id ?? null,
  };
}
