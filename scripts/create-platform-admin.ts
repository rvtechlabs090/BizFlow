// Creates the first Super Admin and prints a one-time password-set link (stdout only).
//   npm run platform:create-admin -- --email you@example.com --name "Your Name"
import nextEnv from "@next/env";
import { parseArgs } from "node:util";
import { logger } from "../src/lib/logger";

nextEnv.loadEnvConfig(process.cwd());

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { email: { type: "string" }, name: { type: "string" }, reissue: { type: "boolean" } },
    strict: true,
  });
  if (!values.email || (!values.name && !values.reissue)) {
    console.error('Usage: create-platform-admin --email <email> --name "<name>" | --email <email> --reissue');
    return 2;
  }
  const { closeDbPools, getAppDb } = await import("../src/modules/core");
  const { createPlatformAdmin, reissuePlatformAdminLink } = await import("../src/modules/platform");
  try {
    if (values.reissue) {
      const r = await reissuePlatformAdminLink(getAppDb(), values.email);
      if (!r.reissued) {
        console.error("Not eligible: needs an active platform admin that has not set a password yet.");
        return 1;
      }
      console.log(`New password-set link (valid until ${r.expiresAt.toISOString()}):\n${r.link}`);
      return 0;
    }
    const r = await createPlatformAdmin(getAppDb(), { email: values.email, name: values.name! });
    if (!r.created) {
      console.error(
        "A user with this email already exists; nothing was changed. If this is a platform admin who never set a password, re-run with --email <email> --reissue.",
      );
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
