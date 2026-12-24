// CI/deploy guard: fails (exit 1) if any tenant_id table in the target database lacks RLS, FORCE,
// or the tenant_isolation policy, if rlsTables drifts from the schema, or if an extra permissive
// policy reaches bizos_app/PUBLIC. Run against a migrated database:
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
