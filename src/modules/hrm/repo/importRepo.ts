import { sql } from "drizzle-orm";
import type { Tx } from "@/modules/core";
import { departments, designations } from "../db/schema/org";
import { employees } from "../db/schema/people";

export type ImportLookups = {
  departments: Map<string, string>; // lower(name) -> id
  designations: Map<string, string>; // lower(title) -> id
  branches: Map<string, string>; // lower(name) -> id
  /** every existing employee, for duplicate checks and manager lookup */
  employees: { id: string; employeeNo: string; nic: string | null; email: string | null; status: string }[];
};

/** One read of everything the import validates against (call inside `withTenant`). */
export async function loadImportLookups(tx: Tx, tenantId: string): Promise<ImportLookups> {
  const [depts, desigs, emps, branches] = await Promise.all([
    tx.select({ id: departments.id, name: departments.name }).from(departments),
    tx.select({ id: designations.id, name: designations.title }).from(designations),
    tx
      .select({
        id: employees.id,
        employeeNo: employees.employeeNo,
        nic: employees.nic,
        email: employees.email,
        status: employees.status,
      })
      .from(employees),
    // `branches` is a core table: hrm queries it by name only (no schema import).
    tx.execute(sql`select id, name from branches where tenant_id = ${tenantId}`),
  ]);
  const byName = (rows: { id: string; name: string }[]) => new Map(rows.map((r) => [r.name.toLowerCase(), r.id]));
  return {
    departments: byName(depts),
    designations: byName(desigs),
    branches: byName(branches.rows as { id: string; name: string }[]),
    employees: emps,
  };
}
