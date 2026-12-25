// Generic approval decision log [03 §5.4]. entity_id is intentionally not an FK (extensible entities).
import { sql } from "drizzle-orm";
import { check, foreignKey, index, pgTable, smallint, text, unique, uuid } from "drizzle-orm/pg-core";
import { idPk, inList, tenantIdCol, timestamps, tstz } from "./columns";
import { employees } from "./people";

export const approvalEntityTypes = ["leave_request"] as const;
export const approvalDecisions = ["approved", "rejected", "cancelled", "submitted"] as const;

export const approvalSteps = pgTable(
  "approval_steps",
  {
    id: idPk(),
    tenantId: tenantIdCol(),
    entityType: text("entity_type", { enum: approvalEntityTypes }).notNull(),
    entityId: uuid("entity_id").notNull(),
    stepNo: smallint("step_no").notNull().default(1),
    /** FK to users in the custom migration. Null for system actions (event handlers). */
    actorUserId: uuid("actor_user_id"),
    actorEmployeeId: uuid("actor_employee_id"),
    decision: text("decision", { enum: approvalDecisions }).notNull(),
    note: text("note"),
    decidedAt: tstz("decided_at").notNull().defaultNow(),
    ...timestamps(),
  },
  (t) => [
    unique("approval_steps_tenant_id_id_key").on(t.tenantId, t.id),
    index("approval_steps_entity_idx").on(t.tenantId, t.entityType, t.entityId),
    check("approval_steps_entity_type_check", sql.raw(`entity_type in (${inList(approvalEntityTypes)})`)),
    check("approval_steps_decision_check", sql.raw(`decision in (${inList(approvalDecisions)})`)),
    foreignKey({
      name: "approval_steps_actor_employee_fk",
      columns: [t.tenantId, t.actorEmployeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }),
  ],
);
