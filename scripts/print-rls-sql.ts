// Prints the RLS SQL for the given tables (default: every name in rlsTables), produced by
// enableTenantRls. Paste the output into a migration created with
//   npx drizzle-kit generate --custom --name=<name>_rls
// Usage: npx tsx scripts/print-rls-sql.ts [table ...]
import { enableTenantRls, rlsTables } from "../src/modules/core/db/rls";

const names = process.argv.slice(2);
const tables = names.length > 0 ? names : [...rlsTables];
process.stdout.write(
  tables.map(enableTenantRls).join("--> statement-breakpoint\n") + "\n",
);
