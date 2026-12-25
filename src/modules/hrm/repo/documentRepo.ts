import { and, asc, eq } from "drizzle-orm";
import type { Tx } from "@/modules/core";
import { documentTypes, employeeDocuments } from "../db/schema/lifecycle";
import { employees } from "../db/schema/people";

export { documentTypes };
export type DocumentRow = typeof employeeDocuments.$inferSelect;
export type DocumentInsert = typeof employeeDocuments.$inferInsert;

export async function insertDocumentRow(tx: Tx, row: DocumentInsert): Promise<DocumentRow> {
  const [r] = await tx.insert(employeeDocuments).values(row).returning();
  return r!;
}

export async function findDocumentRow(tx: Tx, id: string): Promise<DocumentRow | undefined> {
  const [r] = await tx.select().from(employeeDocuments).where(eq(employeeDocuments.id, id));
  return r;
}

export async function listDocumentRows(tx: Tx, employeeId: string, onlyVisibleToEmployee: boolean): Promise<DocumentRow[]> {
  return tx
    .select()
    .from(employeeDocuments)
    .where(
      and(eq(employeeDocuments.employeeId, employeeId), onlyVisibleToEmployee ? eq(employeeDocuments.visibleToEmployee, true) : undefined),
    )
    .orderBy(asc(employeeDocuments.createdAt), asc(employeeDocuments.id));
}

export async function deleteDocumentRow(tx: Tx, id: string): Promise<void> {
  await tx.delete(employeeDocuments).where(eq(employeeDocuments.id, id));
}

export async function setPhotoFileId(tx: Tx, employeeId: string, fileId: string | null): Promise<void> {
  await tx.update(employees).set({ photoFileId: fileId, updatedAt: new Date() }).where(eq(employees.id, employeeId));
}
