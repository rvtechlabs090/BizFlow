// Runs before `next start` (see playwright.config.ts): creates the throwaway database, migrates,
// seeds catalogs, creates a platform admin with a password, then builds the production bundle.
import { spawnSync } from "node:child_process";
import { Pool } from "pg";
import { createDb } from "@/modules/core/db/client";
import { runMigrations } from "@/modules/core/db/migrate";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import { createPlatformAdmin } from "@/modules/platform";
import { resetPassword } from "@/modules/core";

function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

async function main() {
  const name = process.env.E2E_DB_NAME;
  const appUrl = process.env.DATABASE_URL;
  const migratorUrl = process.env.DATABASE_MIGRATOR_URL;
  if (!name || !name.startsWith("bizos_e2e_") || !appUrl || !migratorUrl) throw new Error("e2e env missing");
  if (!appUrl.endsWith(`/${name}`) || !migratorUrl.endsWith(`/${name}`)) throw new Error("refusing: URLs do not point at the e2e database");

  const admin = new Pool({ connectionString: withDatabase(migratorUrl, "postgres"), max: 1 });
  try {
    await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
    await admin.query(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
  const migratorDb = createDb(migratorUrl, 2);
  const appDb = createDb(appUrl, 2);
  try {
    await runMigrations(migratorDb);
    await seedCatalogs(migratorDb);
    const email = process.env.PLATFORM_ADMIN_EMAIL!;
    const created = await createPlatformAdmin(appDb, { email, name: "E2E Platform Admin" });
    if (!created.created) throw new Error("platform admin already exists");
    const token = new URL(created.link).searchParams.get("token");
    if (!token) throw new Error("no token in platform admin link");
    const r = await resetPassword(appDb, token, process.env.PLATFORM_ADMIN_PASSWORD!, {
      mailer: { send: async () => {} },
    });
    if (!r.ok) throw new Error("could not set the platform admin password");
  } finally {
    await Promise.allSettled([migratorDb.$client.end(), appDb.$client.end()]);
  }

  const next = spawnSync(process.execPath, ["node_modules/next/dist/bin/next", "build"], {
    stdio: "inherit",
    env: process.env,
  });
  if (next.status !== 0) throw new Error(`next build failed (${next.status})`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
