import { customType, timestamp, uuid } from "drizzle-orm/pg-core";
import { newId } from "../../../../lib/ids";

/** Case-insensitive text (extension created in migration 0000). */
export const citext = customType<{ data: string }>({
  dataType: () => "citext",
});

/** UUIDv7 primary key, generated in application code. */
export const idPk = () => uuid("id").primaryKey().$defaultFn(newId);

/** `timestamptz` column helper. */
export const tstz = (name: string) => timestamp(name, { withTimezone: true });

/** `created_at` / `updated_at`, both NOT NULL default now(). */
export const timestamps = () => ({
  createdAt: tstz("created_at").notNull().defaultNow(),
  updatedAt: tstz("updated_at").notNull().defaultNow(),
});

/** `tenant_id uuid NOT NULL` (FK added per table, since the referenced table lives elsewhere). */
export const tenantIdCol = () => uuid("tenant_id").notNull();

/** SQL list for a text CHECK constraint: `'a', 'b'`. */
export const inList = (values: readonly string[]) =>
  values.map((v) => `'${v}'`).join(", ");
