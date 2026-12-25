import nextEnv from "@next/env";
import { logger } from "../src/lib/logger";

nextEnv.loadEnvConfig(process.cwd());

async function main() {
  const { closeDbPools } = await import("../src/modules/core/db/client");
  const { runMigrations } = await import("../src/modules/core/db/migrate");
  try {
    await runMigrations();
    logger.info("migrations applied");
  } finally {
    await closeDbPools();
  }
}

main().catch((err) => {
  logger.error("migration failed", { err });
  process.exit(1);
});
