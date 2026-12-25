// Column helpers for hrm tables. hrm may not import core's schema, so these mirror core's
// db/schema/columns.ts (the shapes are identical: UUIDv7 id, tenant_id uuid, timestamptz pair).
import { timestamp, uuid } from "drizzle-orm/pg-core";
import { newId } from "../../../../lib/ids";

export const idPk = () => uuid("id").primaryKey().$defaultFn(newId);
export const tenantIdCol = () => uuid("tenant_id").notNull();
export const timestamps = () => ({
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
/** SQL list for a text CHECK constraint: `'a', 'b'`. */
export const inList = (values: readonly string[]) => values.map((v) => `'${v}'`).join(", ");
export const tstz = (name: string) => timestamp(name, { withTimezone: true });
