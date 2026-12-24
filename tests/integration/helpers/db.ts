import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createDb, type Db } from "@/modules/core/db/client";
import { runMigrations } from "@/modules/core/db/migrate";

export interface TestDatabase {
  appDb: Db;
  migratorDb: Db;
  drop(): Promise<void>;
}

function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set (copy .env.example to .env)`);
  return v;
}

/**
 * Creates a fresh, uniquely named database (owned by bizos_migrator, which has CREATEDB),
 * applies all migrations, and returns handles for both roles. `drop()` closes the pools and
 * drops the database; call it in `afterAll`.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
  const appUrl = requireEnv("DATABASE_URL");
  const migratorUrl = requireEnv("DATABASE_MIGRATOR_URL");
  const name = `bizos_test_${randomUUID().replaceAll("-", "")}`;

  const admin = new Pool({ connectionString: withDatabase(migratorUrl, "postgres"), max: 1 });
  const handles: Db[] = [];
  const dropDatabase = async () => {
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  };

  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    const migratorDb = createDb(withDatabase(migratorUrl, name), 2);
    handles.push(migratorDb);
    const appDb = createDb(withDatabase(appUrl, name), 4);
    handles.push(appDb);
    await runMigrations(migratorDb);

    let dropped = false;
    return {
      appDb,
      migratorDb,
      async drop() {
        if (dropped) return;
        dropped = true;
        try {
          await Promise.allSettled(handles.map((h) => h.$client.end()));
          await dropDatabase();
        } finally {
          await admin.end();
        }
      },
    };
  } catch (err) {
    // Failure path: still release pools and drop the half-built database.
    await Promise.allSettled(handles.map((h) => h.$client.end()));
    try {
      await dropDatabase();
    } finally {
      await admin.end();
    }
    throw err;
  }
}
