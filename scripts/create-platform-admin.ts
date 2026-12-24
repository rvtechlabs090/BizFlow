// Creates the first Super Admin and prints a one-time password-set link (stdout only).
//   npm run platform:create-admin -- --email you@example.com --name "Your Name"
import nextEnv from "@next/env";
import { parseArgs } from "node:util";
import { logger } from "../src/lib/logger";

nextEnv.loadEnvConfig(process.cwd());

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { email: { type: "string" }, name: { type: "string" } },
    strict: true,
  });
  if (!values.email || !values.name) {
    console.error('Usage: create-platform-admin --email <email> --name "<name>"');
    return 2;
  }
  const { closeDbPools, getAppDb } = await import("../src/modules/core");
  const { createPlatformAdmin } = await import("../src/modules/platform");
  try {
    const r = await createPlatformAdmin(getAppDb(), { email: values.email, name: values.name });
    if (!r.created) {
      console.error("A user with this email already exists; nothing was changed.");
      return 1;
    }
    // The token is written to stdout only, never to the structured log.
    console.log(`Platform admin created. Set the password (valid until ${r.expiresAt.toISOString()}):\n${r.link}`);
    return 0;
  } finally {
    await closeDbPools();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    logger.error("create-platform-admin failed", { message: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  },
);
