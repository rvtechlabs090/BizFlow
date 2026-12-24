// Platform tables [03 §5.1]. Global (no RLS): tenants, plans, modules, plan_modules, permissions.
// Tenant-owned (RLS, see rls.ts): subscriptions, tenant_modules.
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { idPk, inList, tenantIdCol, timestamps, tstz } from "./columns";

export const tenantStatuses = [
  "pending",
  "active",
  "suspended",
  "closed",
] as const;
export const subscriptionStatuses = [
  "trial",
  "active",
  "grace",
  "past_due",
  "cancelled",
  "expired",
] as const;

export const tenants = pgTable(
  "tenants",
  {
    id: idPk(),
    name: text("name").notNull(),
    slug: text("slug").unique(),
    status: text("status", { enum: tenantStatuses })
      .notNull()
      .default("pending"),
    country: text("country").notNull().default("LK"),
    currency: text("currency").notNull().default("LKR"),
    timezone: text("timezone").notNull().default("Asia/Colombo"),
    closedAt: tstz("closed_at"),
    ...timestamps(),
  },
  () => [
    check(
      "tenants_status_check",
      sql.raw(`status in (${inList(tenantStatuses)})`),
    ),
  ],
);

export const plans = pgTable("plans", {
  id: idPk(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  priceMonthly: numeric("price_monthly", { precision: 14, scale: 2 })
    .notNull()
    .default("0"),
  priceAnnual: numeric("price_annual", { precision: 14, scale: 2 })
    .notNull()
    .default("0"),
  /** null = unlimited */
  maxEmployees: integer("max_employees"),
  maxUsers: integer("max_users"),
  maxBranches: integer("max_branches"),
  isActive: boolean("is_active").notNull().default(true),
  ...timestamps(),
});

/** Module catalog; natural key `code` (core, hrm, attendance, payroll, crm, self_service, reports). */
export const modules = pgTable("modules", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
  dependsOn: text("depends_on")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  ...timestamps(),
});

export const planModules = pgTable(
  "plan_modules",
  {
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id, { onDelete: "cascade" }),
    moduleCode: text("module_code")
      .notNull()
      .references(() => modules.code),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.planId, t.moduleCode] })],
);

/** Permission catalog; natural key `code` (`<module>.<resource>.<action>`). */
export const permissions = pgTable(
  "permissions",
  {
    code: text("code").primaryKey(),
    moduleCode: text("module_code")
      .notNull()
      .references(() => modules.code),
    description: text("description").notNull(),
    supportsScope: boolean("supports_scope").notNull().default(false),
    ...timestamps(),
  },
  (t) => [index("permissions_module_code_idx").on(t.moduleCode)],
);

export const subscriptions = pgTable(
  "subscriptions",
  {
    id: idPk(),
    tenantId: tenantIdCol().references(() => tenants.id),
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id),
    status: text("status", { enum: subscriptionStatuses }).notNull(),
    periodStart: tstz("period_start"),
    periodEnd: tstz("period_end"),
    trialEndsAt: tstz("trial_ends_at"),
    cancelAt: tstz("cancel_at"),
    ...timestamps(),
  },
  (t) => [
    unique("subscriptions_tenant_id_id_key").on(t.tenantId, t.id),
    index("subscriptions_tenant_id_idx").on(t.tenantId, t.createdAt),
    check(
      "subscriptions_status_check",
      sql.raw(`status in (${inList(subscriptionStatuses)})`),
    ),
  ],
);

export const tenantModules = pgTable(
  "tenant_modules",
  {
    tenantId: tenantIdCol().references(() => tenants.id),
    moduleCode: text("module_code")
      .notNull()
      .references(() => modules.code),
    enabled: boolean("enabled").notNull().default(true),
    enabledAt: tstz("enabled_at"),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.moduleCode] })],
);
