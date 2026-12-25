import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { Pool } from "pg";
import { createDb, type Db, type Tx } from "@/modules/core/db/client";
import { runMigrations } from "@/modules/core/db/migrate";

export interface TestDatabase {
  appDb: Db;
  /** Connection string of the app role for this database (for extra pools). */
  appUrl: string;
  migratorDb: Db;
  drop(): Promise<void>;
}

/**
 * Runs `fn` in a transaction with `app.tenant_id` set (transaction-local). Needed even on the
 * migrator handle: tenant tables use FORCE ROW LEVEL SECURITY, so the owner is not exempt.
 */
export async function asTenant<T>(
  db: Db,
  tenantId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.tenant_id', ${tenantId}, true)`,
    );
    return fn(tx);
  });
}

/** Postgres SQLSTATE of an error thrown through Drizzle (which wraps the driver error in `cause`). */
export function pgCode(err: unknown): string | undefined {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | undefined;
  const code = e?.cause?.code ?? e?.code;
  return typeof code === "string" ? code : undefined;
}

/** The violated constraint name of a Postgres error (also looks through drizzle's `cause`). */
export function pgConstraint(err: unknown): string | undefined {
  const e = err as { constraint?: unknown; cause?: { constraint?: unknown } } | undefined;
  const c = e?.cause?.constraint ?? e?.constraint;
  return typeof c === "string" ? c : undefined;
}

/** Awaits `p`, expecting it to reject; returns the rejection (fails if it resolves). */
export async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error("expected the operation to fail, but it succeeded");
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
 * applies all migrations, and returns handles for both roles (`appPoolMax` sizes the app pool, default 4). `drop()` closes the pools and
 * drops the database; call it in `afterAll`.
 */
export async function createTestDatabase(
  opts: { appPoolMax?: number } = {},
): Promise<TestDatabase> {
  const appUrl = requireEnv("DATABASE_URL");
  const migratorUrl = requireEnv("DATABASE_MIGRATOR_URL");
  const name = `bizos_test_${randomUUID().replaceAll("-", "")}`;

  const admin = new Pool({
    connectionString: withDatabase(migratorUrl, "postgres"),
    max: 1,
  });
  const handles: Db[] = [];
  // pool.end() resolves when the socket closes, but the server backend may still be exiting
  // (SQLSTATE 55006 object in use). FORCE would try to terminate bizos_app backends, which the
  // migrator may not do (42501), so drop plainly and retry with a bounded backoff.
  const dropDatabase = async () => {
    let last: unknown;
    for (let i = 0; i < 20; i++) {
      try {
        await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
        return;
      } catch (err) {
        last = err;
        if (pgCode(err) !== "55006" && pgCode(err) !== "42501") throw err;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    throw last;
  };

  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    const migratorDb = createDb(withDatabase(migratorUrl, name), 2);
    handles.push(migratorDb);
    const testAppUrl = withDatabase(appUrl, name);
    const appDb = createDb(testAppUrl, opts.appPoolMax ?? 4);
    handles.push(appDb);
    await runMigrations(migratorDb);

    let dropped = false;
    return {
      appDb,
      appUrl: testAppUrl,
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
