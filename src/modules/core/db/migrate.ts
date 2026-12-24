import path from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { getMigratorDb, type Db } from "./client";

/** Applies the `drizzle/` migrations as `bizos_migrator` (or to the given migrator handle). */
export async function runMigrations(db: Db = getMigratorDb()): Promise<void> {
  await migrate(db, { migrationsFolder: path.resolve(process.cwd(), "drizzle") });
}
