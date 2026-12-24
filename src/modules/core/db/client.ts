import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { env } from "@/lib/env";

export type Db = NodePgDatabase<Record<string, never>> & { $client: Pool };
/** Parameter type of the callback given to `db.transaction(...)`. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Builds a Drizzle handle over a new pool for the given connection string. */
export function createDb(connectionString: string, max = 10): Db {
  const pool = new Pool({ connectionString, max });
  return drizzle({ client: pool }) as Db;
}

let appDb: Db | undefined;
let migratorDb: Db | undefined;

/** Pool connected as `bizos_app` (runtime role: not owner, no BYPASSRLS). */
export function getAppDb(): Db {
  appDb ??= createDb(env.DATABASE_URL);
  return appDb;
}

/** Pool connected as `bizos_migrator` (schema owner; migrations only). */
export function getMigratorDb(): Db {
  migratorDb ??= createDb(env.DATABASE_MIGRATOR_URL, 2);
  return migratorDb;
}

/** Runs `select 1` through the app pool; rejects if the database is unreachable. */
export async function pingDb(): Promise<void> {
  await getAppDb().execute(sql`select 1`);
}
