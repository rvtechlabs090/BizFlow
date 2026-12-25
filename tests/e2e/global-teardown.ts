import { rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { Pool } from "pg";

/** Drops the throwaway e2e database (retrying while the server's connections drain). */
export default async function globalTeardown() {
  const storage = process.env.E2E_STORAGE_DIR;
  if (storage && path.basename(storage).startsWith("bizos-e2e-storage-") && path.dirname(storage) === path.resolve(tmpdir())) {
    rmSync(storage, { recursive: true, force: true });
  }
  const name = process.env.E2E_DB_NAME;
  const migratorUrl = process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_MIGRATOR_URL;
  if (!name || !name.startsWith("bizos_e2e_") || !migratorUrl) return;
  const u = new URL(migratorUrl);
  u.pathname = "/postgres";
  const admin = new Pool({ connectionString: u.toString(), max: 1 });
  try {
    let last: unknown;
    for (let i = 0; i < 30; i++) {
      try {
        // The server (still running during global teardown) holds pooled connections: FORCE evicts them.
        // FORCE needs superuser (DATABASE_ADMIN_URL); with the migrator it fails and we retry plainly.
        await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
        return;
      } catch (err) {
        last = err;
        const code = (err as { code?: string }).code;
        if (code !== "55006" && code !== "42501") throw err;
        if (code === "42501") {
          try {
            await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
            return;
          } catch {
            /* retry */
          }
        }
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    console.warn(`could not drop ${name}: ${String(last)} (drop it manually)`);
  } finally {
    await admin.end();
  }
}
