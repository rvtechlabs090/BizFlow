import nextEnv from "@next/env";
import { logger } from "../src/lib/logger";

nextEnv.loadEnvConfig(process.cwd());

async function main() {
  const { closeDbPools, getMigratorDb } = await import(
    "../src/modules/core/db/client"
  );
  const { seedCatalogs } = await import("../src/modules/core/tenancy/seed");
  try {
    await seedCatalogs(getMigratorDb());
    logger.info("catalogs seeded");
  } finally {
    await closeDbPools();
  }
}

main().catch((err) => {
  logger.error("seed failed", { err });
  process.exit(1);
});
