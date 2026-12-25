// Atomic per-tenant counters (employee numbers) [Phase 2A].
import { bigint, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { tenantIdCol, timestamps } from "./columns";

export const hrmCounters = pgTable(
  "hrm_counters",
  {
    tenantId: tenantIdCol(),
    key: text("key").notNull(),
    value: bigint("value", { mode: "number" }).notNull().default(0),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.key] })],
);
