// CI/deploy guard, sharing findRlsProblems with tests/integration/rls-coverage.test.ts (single
// source of truth). Exits 1 if any tenant_id table lacks RLS/FORCE, if its tenant_isolation policy
// is not PERMISSIVE / FOR ALL / TO PUBLIC with the standard USING and WITH CHECK expression, if
// rlsTables drifts from the schema, or if another permissive policy reaches bizos_app (directly,
// via PUBLIC, or via an inherited role). Run against a migrated database:
//   npm run db:migrate && npm run db:rls-check
import nextEnv from "@next/env";
import { logger } from "../src/lib/logger";

nextEnv.loadEnvConfig(process.cwd());

async function main(): Promise<number> {
  const { closeDbPools, getMigratorDb } =
    await import("../src/modules/core/db/client");
  const { findRlsProblems, rlsTables } =
    await import("../src/modules/core/db/rls");
  try {
    const problems = await findRlsProblems(getMigratorDb());
    if (problems.length > 0) {
      logger.error("rls check failed", { problems });
      return 1;
    }
    logger.info("rls check passed", { tables: rlsTables.length });
    return 0;
  } finally {
    await closeDbPools();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    logger.error("rls check crashed", { err });
    process.exit(1);
  },
);
