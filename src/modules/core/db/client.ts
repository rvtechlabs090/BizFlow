import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

export type Db = NodePgDatabase<Record<string, never>> & { $client: Pool };
/** Parameter type of the callback given to `db.transaction(...)`. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export const CONNECTION_TIMEOUT_MS = 5_000;

/** Builds a Drizzle handle over a new pool for the given connection string. */
export function createDb(connectionString: string, max = 10, label = "app"): Db {
  const pool = new Pool({
    connectionString,
    max,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
  });
  // An idle client dying (e.g. Postgres restart) emits 'error' on the pool; unhandled it would crash Node.
  // Log only code + message: the pg error can reference the client (connection string, socket).
  pool.on("error", (err: Error & { code?: string }) =>
    logger.error("db pool error", { pool: label, code: err.code, message: err.message }),
  );
  return drizzle({ client: pool }) as Db;
}

// Cached on globalThis so Next dev HMR re-evaluating this module does not leak pools.
const g = globalThis as typeof globalThis & { __bizosDb?: { app?: Db; migrator?: Db } };
const cache = (g.__bizosDb ??= {});

/** Pool connected as `bizos_app` (runtime role: not owner, no BYPASSRLS). */
export function getAppDb(): Db {
  cache.app ??= createDb(env.DATABASE_URL);
  return cache.app;
}

/** Pool connected as `bizos_migrator` (schema owner; migrations only). */
export function getMigratorDb(): Db {
  cache.migrator ??= createDb(env.DATABASE_MIGRATOR_URL, 2, "migrator");
  return cache.migrator;
}

/** Ends and forgets the cached pools (scripts, shutdown). */
export async function closeDbPools(): Promise<void> {
  const dbs = [cache.app, cache.migrator];
  cache.app = undefined;
  cache.migrator = undefined;
  await Promise.all(dbs.map((d) => d?.$client.end()));
}

/** Runs `select 1` through the app pool; rejects if the database is unreachable. */
export async function pingDb(): Promise<void> {
  await getAppDb().execute(sql`select 1`);
}
