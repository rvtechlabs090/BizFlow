import { sql } from "drizzle-orm";
import type { Tx } from "@/modules/core";

/**
 * Departments an employee's `department` scope covers: their own department, the departments they
 * head, and every descendant of those (recursive CTE; UNION de-duplicates and ends on cycles), plus
 * the employee's branch. One round-trip. Tenant-scoped by RLS: call inside the tenant transaction.
 */
export async function departmentScopeForEmployee(
  tx: Tx,
  employeeId: string,
): Promise<{ departmentIds: string[]; branchId: string | null }> {
  const r = await tx.execute<{ id: string | null; branch_id: string | null }>(sql`
    with recursive seed as (
      select department_id as id from employees where id = ${employeeId} and department_id is not null
      union
      select id from departments where head_employee_id = ${employeeId}
    ), tree as (
      select id from seed
      union
      select d.id from departments d join tree on d.parent_id = tree.id
    )
    select tree.id as id, (select branch_id from employees where id = ${employeeId}) as branch_id from tree
    union all
    select null, (select branch_id from employees where id = ${employeeId})
    where not exists (select 1 from tree)`);
  const ids = r.rows.map((x) => x.id).filter((x): x is string => !!x);
  return { departmentIds: ids, branchId: r.rows[0]?.branch_id ?? null };
}

/** True when the employee has left (resigned, terminated or retired). */
export async function employeeHasExited(tx: Tx, employeeId: string): Promise<boolean> {
  const r = await tx.execute(
    sql`select 1 from employees where id = ${employeeId} and status in ('resigned', 'terminated', 'retired') limit 1`,
  );
  return r.rows.length > 0;
}
