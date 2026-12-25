// Adds the HRM permissions the role templates grant to the SYSTEM roles of EXISTING tenants
// (new tenants get them at provisioning). Idempotent; never touches custom roles or codes a role
// already holds. Runs as the migrator role.
//   npm run db:backfill-roles -- --dry-run
//   npm run db:backfill-roles
// In production pass --yes. Caches refresh within their TTL; restart the app to apply at once.
import nextEnv from "@next/env";
import { parseArgs } from "node:util";
import { logger } from "../src/lib/logger";

nextEnv.loadEnvConfig(process.cwd());

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { "dry-run": { type: "boolean" }, yes: { type: "boolean" } },
    strict: true,
  });
  if (process.env.NODE_ENV === "production" && !values.yes) {
    console.error("Refusing to run with NODE_ENV=production without --yes (use --dry-run to preview).");
    return 2;
  }
  const { closeDbPools, getMigratorDb } = await import("../src/modules/core/db/client");
  const { backfillRolePermissions } = await import("../src/modules/core/authz/backfill");
  try {
    const dryRun = values["dry-run"] ?? false;
    const r = await backfillRolePermissions(getMigratorDb(), { dryRun });
    console.log(
      `${dryRun ? "[dry run] would add" : "Added"} ${r.grants} grant(s) to ${r.rolesTouched} role(s) across ${r.tenants} tenant(s).`,
    );
    for (const [key, n] of Object.entries(r.byRole)) console.log(`  ${key}: ${n}`);
    return 0;
  } finally {
    await closeDbPools();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    logger.error("backfill-role-permissions failed", { message: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  },
);
