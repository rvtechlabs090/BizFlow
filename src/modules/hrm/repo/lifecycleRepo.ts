import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Tx } from "@/modules/core";
import { departments } from "../db/schema/org";
import { lifecycleCases } from "../db/schema/lifecycle";

export type CaseRow = typeof lifecycleCases.$inferSelect;

export async function insertCase(tx: Tx, row: typeof lifecycleCases.$inferInsert): Promise<CaseRow> {
  const [r] = await tx.insert(lifecycleCases).values(row).returning();
  return r!;
}

export async function findCase(tx: Tx, id: string): Promise<CaseRow | undefined> {
  const [r] = await tx.select().from(lifecycleCases).where(eq(lifecycleCases.id, id));
  return r;
}

export async function findOpenCase(tx: Tx, employeeId: string, type: CaseRow["type"]): Promise<CaseRow | undefined> {
  const [r] = await tx
    .select()
    .from(lifecycleCases)
    .where(and(eq(lifecycleCases.employeeId, employeeId), eq(lifecycleCases.type, type), eq(lifecycleCases.status, "open")));
  return r;
}

/** Every open case of an employee, whatever its type. */
export async function listOpenCases(tx: Tx, employeeId: string): Promise<CaseRow[]> {
  return tx
    .select()
    .from(lifecycleCases)
    .where(and(eq(lifecycleCases.employeeId, employeeId), eq(lifecycleCases.status, "open")));
}

/** Open resignation/termination cases of an employee (they drive `on_notice`). */
export async function listOpenExitCases(tx: Tx, employeeId: string): Promise<CaseRow[]> {
  return tx
    .select()
    .from(lifecycleCases)
    .where(
      and(
        eq(lifecycleCases.employeeId, employeeId),
        eq(lifecycleCases.status, "open"),
        inArray(lifecycleCases.type, ["resignation", "termination"]),
      ),
    );
}

/** Only ever changes an open case; `undefined` when the case is already closed (or gone). */
export async function updateOpenCase(
  tx: Tx,
  id: string,
  patch: Partial<typeof lifecycleCases.$inferInsert>,
): Promise<CaseRow | undefined> {
  const [r] = await tx
    .update(lifecycleCases)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(lifecycleCases.id, id), eq(lifecycleCases.status, "open")))
    .returning();
  return r;
}

/** Newest first. */
export async function listCaseRows(tx: Tx, employeeId: string): Promise<CaseRow[]> {
  return tx
    .select()
    .from(lifecycleCases)
    .where(eq(lifecycleCases.employeeId, employeeId))
    .orderBy(desc(lifecycleCases.createdAt), desc(lifecycleCases.id));
}

/** Clears the head of every department headed by `employeeId`; returns the affected departments. */
export async function clearDepartmentHeads(tx: Tx, employeeId: string): Promise<{ id: string; name: string }[]> {
  const headed = await tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(eq(departments.headEmployeeId, employeeId))
    .orderBy(asc(departments.id));
  if (headed.length === 0) return [];
  await tx
    .update(departments)
    .set({ headEmployeeId: null, updatedAt: new Date() })
    .where(eq(departments.headEmployeeId, employeeId));
  return headed;
}
