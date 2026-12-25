import { and, asc, eq, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Tx } from "@/modules/core";
import { departments, employees } from "../db/schema";

export type DepartmentRow = {
  id: string;
  name: string;
  code: string | null;
  parentId: string | null;
  headEmployeeId: string | null;
  headName: string | null;
  branchId: string | null;
  employeeCount: number;
  createdAt: Date;
  updatedAt: Date;
};

const head = alias(employees, "head");

const selection = {
  id: departments.id,
  name: departments.name,
  code: departments.code,
  parentId: departments.parentId,
  headEmployeeId: departments.headEmployeeId,
  headName: head.fullName,
  branchId: departments.branchId,
  employeeCount: sql<number>`(select count(*)::int from employees e where e.department_id = ${departments.id})`,
  createdAt: departments.createdAt,
  updatedAt: departments.updatedAt,
};

const base = (tx: Tx) =>
  tx
    .select(selection)
    .from(departments)
    .leftJoin(head, and(eq(head.tenantId, departments.tenantId), eq(head.id, departments.headEmployeeId)));

/** Tenant-scoped (RLS): call inside `withTenant`. */
export async function listDepartmentRows(tx: Tx): Promise<DepartmentRow[]> {
  return base(tx).orderBy(asc(sql`lower(${departments.name})`), asc(departments.id));
}

export async function findDepartmentRow(tx: Tx, id: string): Promise<DepartmentRow | undefined> {
  const [r] = await base(tx).where(eq(departments.id, id));
  return r;
}

export async function departmentNameTaken(tx: Tx, name: string, exceptId?: string): Promise<boolean> {
  const where = exceptId
    ? and(sql`lower(${departments.name}) = lower(${name})`, ne(departments.id, exceptId))
    : sql`lower(${departments.name}) = lower(${name})`;
  const [r] = await tx.select({ id: departments.id }).from(departments).where(where).limit(1);
  return !!r;
}

export async function insertDepartmentRow(
  tx: Tx,
  v: { tenantId: string; name: string; code: string | null; parentId: string | null; headEmployeeId: string | null; branchId: string | null },
): Promise<string> {
  const [r] = await tx.insert(departments).values(v).returning({ id: departments.id });
  return r!.id;
}

export async function updateDepartmentRow(
  tx: Tx,
  id: string,
  patch: { name?: string; code?: string | null; parentId?: string | null; headEmployeeId?: string | null; branchId?: string | null },
): Promise<void> {
  await tx.update(departments).set({ ...patch, updatedAt: new Date() }).where(eq(departments.id, id));
}

export async function deleteDepartmentRow(tx: Tx, id: string): Promise<void> {
  await tx.delete(departments).where(eq(departments.id, id));
}

export async function countChildDepartments(tx: Tx, id: string): Promise<number> {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(departments)
    .where(eq(departments.parentId, id));
  return r?.n ?? 0;
}

export async function countDepartmentEmployees(tx: Tx, id: string): Promise<number> {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(employees)
    .where(eq(employees.departmentId, id));
  return r?.n ?? 0;
}

/** True when `candidateParentId` is `deptId` itself or one of its descendants (walks up from the candidate). */
export async function wouldCreateDepartmentCycle(tx: Tx, deptId: string, candidateParentId: string): Promise<boolean> {
  const r = await tx.execute(sql`
    with recursive up(id, parent_id) as (
      select id, parent_id from departments where id = ${candidateParentId}
      union
      select d.id, d.parent_id from departments d join up on d.id = up.parent_id
    )
    select 1 as hit from up where id = ${deptId} limit 1`);
  return r.rows.length > 0;
}

/** RLS hides other tenants' branches, so a foreign id reads as absent. `branches` is a core table (raw SQL). */
export async function branchExists(tx: Tx, branchId: string): Promise<boolean> {
  const r = await tx.execute(sql`select 1 from branches where id = ${branchId} limit 1`);
  return r.rows.length > 0;
}

export async function isHeadEligible(tx: Tx, employeeId: string): Promise<boolean> {
  const [r] = await tx
    .select({ id: employees.id })
    .from(employees)
    .where(and(eq(employees.id, employeeId), sql`${employees.status} in ('active', 'on_notice')`))
    .limit(1);
  return !!r;
}

export async function listHeadCandidateRows(tx: Tx): Promise<{ id: string; employeeNo: string; fullName: string }[]> {
  return tx
    .select({ id: employees.id, employeeNo: employees.employeeNo, fullName: employees.fullName })
    .from(employees)
    .where(sql`${employees.status} in ('active', 'on_notice')`)
    .orderBy(asc(sql`lower(${employees.fullName})`), asc(employees.id));
}
