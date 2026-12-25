// Holiday calendar [03 §5.4].
import { sql } from "drizzle-orm";
import { check, date, pgTable, text, unique, uniqueIndex, type PgTableExtraConfigValue } from "drizzle-orm/pg-core";
import { idPk, inList, tenantIdCol, timestamps } from "./columns";

export const holidayTypes = ["public", "mercantile", "poya", "company"] as const;

export const holidays = pgTable(
  "holidays",
  {
    id: idPk(),
    tenantId: tenantIdCol(),
    holidayDate: date("holiday_date", { mode: "string" }).notNull(),
    name: text("name").notNull(),
    type: text("type", { enum: holidayTypes }).notNull(),
    ...timestamps(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("holidays_tenant_id_id_key").on(t.tenantId, t.id),
    uniqueIndex("holidays_tenant_date_name_uniq").on(t.tenantId, t.holidayDate, sql`lower(${t.name})`),
    check("holidays_name_check", sql.raw(`char_length(name) between 1 and 100`)),
    check("holidays_type_check", sql.raw(`type in (${inList(holidayTypes)})`)),
  ],
);
