// Audit and outbox tables [03 §5.2].
// audit_logs, outbox_events: tenant-owned (RLS). platform_audit_logs: global, no RLS (ruling R1).
// Both audit tables are insert-only for bizos_app (UPDATE/DELETE/TRUNCATE revoked in migration).
import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { idPk, tenantIdCol, timestamps, tstz } from "./columns";
import { users } from "./identity";
import { tenants } from "./platform";

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: idPk(),
    tenantId: tenantIdCol().references(() => tenants.id),
    actorUserId: uuid("actor_user_id").references(() => users.id),
    actingAsSupport: boolean("acting_as_support").notNull().default(false),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    before: jsonb("before"),
    after: jsonb("after"),
    ip: text("ip"),
    requestId: text("request_id"),
    /** Insert-only rows: `at` is the only timestamp (no updated_at). */
    at: tstz("at").notNull().defaultNow(),
  },
  (t) => [index("audit_logs_tenant_id_at_idx").on(t.tenantId, t.at)],
);

/** Platform-staff actions (tenant suspension, etc.); not tenant-scoped. */
export const platformAuditLogs = pgTable(
  "platform_audit_logs",
  {
    id: idPk(),
    actorUserId: uuid("actor_user_id").references(() => users.id),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    after: jsonb("after"),
    ip: text("ip"),
    at: tstz("at").notNull().defaultNow(),
  },
  (t) => [index("platform_audit_logs_at_idx").on(t.at)],
);

/** Transactional outbox: written in the same transaction as the change it announces. */
export const outboxEvents = pgTable(
  "outbox_events",
  {
    id: idPk(),
    tenantId: tenantIdCol().references(() => tenants.id),
    type: text("type").notNull(),
    payload: jsonb("payload")
      .notNull()
      .default(sql`'{}'::jsonb`),
    processedAt: tstz("processed_at"),
    attempts: integer("attempts").notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    index("outbox_events_tenant_id_pending_idx")
      .on(t.tenantId, t.createdAt)
      .where(sql`processed_at is null`),
  ],
);
