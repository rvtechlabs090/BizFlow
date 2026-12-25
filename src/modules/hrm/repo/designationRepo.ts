import { and, asc, eq, ne, sql } from "drizzle-orm";
import type { Tx } from "@/modules/core";
import { designations, employees } from "../db/schema";

export type DesignationRow = {
  id: string;
  title: string;
  level: number | null;
  reportsToDesignationId: string | null;
  employeeCount: number;
  createdAt: Date;
  updatedAt: Date;
};

const selection = {
  id: designations.id,
  title: designations.title,
  level: designations.level,
  reportsToDesignationId: designations.reportsToDesignationId,
  employeeCount: sql<number>`(select count(*)::int from employees e where e.designation_id = "designations"."id")`,
  createdAt: designations.createdAt,
  updatedAt: designations.updatedAt,
};

export async function listDesignationRows(tx: Tx): Promise<DesignationRow[]> {
  return tx.select(selection).from(designations).orderBy(asc(sql`lower(${designations.title})`), asc(designations.id));
}

export async function findDesignationRow(tx: Tx, id: string): Promise<DesignationRow | undefined> {
  const [r] = await tx.select(selection).from(designations).where(eq(designations.id, id));
  return r;
}

export async function designationTitleTaken(tx: Tx, title: string, exceptId?: string): Promise<boolean> {
  const where = exceptId
    ? and(sql`lower(${designations.title}) = lower(${title})`, ne(designations.id, exceptId))
    : sql`lower(${designations.title}) = lower(${title})`;
  const [r] = await tx.select({ id: designations.id }).from(designations).where(where).limit(1);
  return !!r;
}

export async function insertDesignationRow(
  tx: Tx,
  v: { tenantId: string; title: string; level: number | null; reportsToDesignationId: string | null },
): Promise<string> {
  const [r] = await tx.insert(designations).values(v).returning({ id: designations.id });
  return r!.id;
}

export async function updateDesignationRow(
  tx: Tx,
  id: string,
  patch: { title?: string; level?: number | null; reportsToDesignationId?: string | null },
): Promise<void> {
  await tx.update(designations).set({ ...patch, updatedAt: new Date() }).where(eq(designations.id, id));
}

export async function deleteDesignationRow(tx: Tx, id: string): Promise<void> {
  await tx.delete(designations).where(eq(designations.id, id));
}

export async function countDesignationEmployees(tx: Tx, id: string): Promise<number> {
  const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(employees).where(eq(employees.designationId, id));
  return r?.n ?? 0;
}

export async function countDesignationReports(tx: Tx, id: string): Promise<number> {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(designations)
    .where(eq(designations.reportsToDesignationId, id));
  return r?.n ?? 0;
}

/** True when `candidateId` is `designationId` itself or reports (transitively) up to it. */
export async function wouldCreateDesignationCycle(tx: Tx, designationId: string, candidateId: string): Promise<boolean> {
  const r = await tx.execute(sql`
    with recursive up(id, reports_to) as (
      select id, reports_to_designation_id from designations where id = ${candidateId}
      union
      select d.id, d.reports_to_designation_id from designations d join up on d.id = up.reports_to
    )
    select 1 as hit from up where id = ${designationId} limit 1`);
  return r.rows.length > 0;
}
