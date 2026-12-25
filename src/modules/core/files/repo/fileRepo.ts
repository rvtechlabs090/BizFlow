import { eq, inArray } from "drizzle-orm";
import type { Tx } from "../../db/client";
import { files } from "../../db/schema";

export type FileRow = typeof files.$inferSelect;

export async function insertFile(
  tx: Tx,
  row: typeof files.$inferInsert,
): Promise<FileRow> {
  const [r] = await tx.insert(files).values(row).returning();
  return r!;
}

export async function findFile(tx: Tx, id: string): Promise<FileRow | undefined> {
  const [r] = await tx.select().from(files).where(eq(files.id, id)).limit(1);
  return r;
}

export async function deleteFile(tx: Tx, id: string): Promise<FileRow | undefined> {
  const [r] = await tx.delete(files).where(eq(files.id, id)).returning();
  return r;
}

export async function findFiles(tx: Tx, ids: string[]): Promise<FileRow[]> {
  if (ids.length === 0) return [];
  return tx.select().from(files).where(inArray(files.id, ids));
}
