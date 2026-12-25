// Per-tenant HRM settings (weekly-off days). One row per tenant, created lazily.
import { sql } from "drizzle-orm";
import { check, pgTable, smallint, unique } from "drizzle-orm/pg-core";
import { idPk, tenantIdCol, timestamps } from "./columns";

export const hrmSettings = pgTable(
  "hrm_settings",
  {
    id: idPk(),
    tenantId: tenantIdCol(),
    /** ISO weekday numbers, 1=Mon..7=Sun. */
    weeklyOffDays: smallint("weekly_off_days").array().notNull().default(sql`'{6,7}'::smallint[]`),
    ...timestamps(),
  },
  (t) => [
    unique("hrm_settings_tenant_key").on(t.tenantId),
    unique("hrm_settings_tenant_id_id_key").on(t.tenantId, t.id),
    check("hrm_settings_weekly_off_days_check", sql.raw(`weekly_off_days <@ array[1,2,3,4,5,6,7]::smallint[]`)),
  ],
);
