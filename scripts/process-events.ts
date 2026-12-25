// Processes pending outbox events once (a scheduler/cron calls this or POST /api/internal/events):
//   npm run events:process
import nextEnv from "@next/env";
import { logger } from "../src/lib/logger";

nextEnv.loadEnvConfig(process.cwd());

async function main(): Promise<number> {
  const { closeDbPools, processOutboxBatch } = await import("../src/modules/core");
  const { registerEventHandlers } = await import("../src/app/_lib/eventBootstrap");
  registerEventHandlers();
  try {
    const result = await processOutboxBatch();
    logger.info("events processed", result);
    return result.failed > 0 || result.poisoned > 0 ? 1 : 0;
  } finally {
    await closeDbPools();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    logger.error("events:process crashed", { err });
    process.exit(1);
  },
);
