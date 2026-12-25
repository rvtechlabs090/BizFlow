// Employment history, documents and lifecycle cases [03 §5.3].
import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, jsonb, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { idPk, inList, tenantIdCol, timestamps, tstz } from "./columns";
import { employees } from "./people";

export const changeTypes = ["join", "promotion", "transfer", "status", "confirmation", "exit"] as const;
export const documentTypes = ["nic_copy", "contract", "certificate", "cv", "other"] as const;
export const caseTypes = ["onboarding", "resignation", "termination"] as const;
export const caseStatuses = ["open", "completed", "cancelled"] as const;

export const employmentHistory = pgTable(
  "employment_history",
  {
    id: idPk(),
    tenantId: tenantIdCol(),
    employeeId: uuid("employee_id").notNull(),
    effectiveOn: date("effective_on", { mode: "string" }).notNull(),
    changeType: text("change_type", { enum: changeTypes }).notNull(),
    from: jsonb("from"),
    to: jsonb("to"),
    note: text("note"),
    /** FK to users in the custom migration. */
    createdBy: uuid("created_by"),
    ...timestamps(),
  },
  (t) => [
    unique("employment_history_tenant_id_id_key").on(t.tenantId, t.id),
    index("employment_history_employee_idx").on(t.tenantId, t.employeeId, t.effectiveOn),
    check("employment_history_change_type_check", sql.raw(`change_type in (${inList(changeTypes)})`)),
    foreignKey({
      name: "employment_history_employee_fk",
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }),
  ],
);

export const employeeDocuments = pgTable(
  "employee_documents",
  {
    id: idPk(),
    tenantId: tenantIdCol(),
    employeeId: uuid("employee_id").notNull(),
    type: text("type", { enum: documentTypes }).notNull(),
    /** FK to files (tenant_id, id) in the custom migration. */
    fileId: uuid("file_id").notNull(),
    title: text("title").notNull(),
    visibleToEmployee: boolean("visible_to_employee").notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    unique("employee_documents_tenant_id_id_key").on(t.tenantId, t.id),
    index("employee_documents_employee_idx").on(t.tenantId, t.employeeId),
    check("employee_documents_type_check", sql.raw(`type in (${inList(documentTypes)})`)),
    foreignKey({
      name: "employee_documents_employee_fk",
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }),
  ],
);

export const lifecycleCases = pgTable(
  "lifecycle_cases",
  {
    id: idPk(),
    tenantId: tenantIdCol(),
    employeeId: uuid("employee_id").notNull(),
    type: text("type", { enum: caseTypes }).notNull(),
    status: text("status", { enum: caseStatuses }).notNull().default("open"),
    noticeDate: date("notice_date", { mode: "string" }),
    lastWorkingDay: date("last_working_day", { mode: "string" }),
    reason: text("reason"),
    checklist: jsonb("checklist").notNull().default(sql`'[]'::jsonb`),
    completedAt: tstz("completed_at"),
    exitStatus: text("exit_status"),
    ...timestamps(),
  },
  (t) => [
    unique("lifecycle_cases_tenant_id_id_key").on(t.tenantId, t.id),
    index("lifecycle_cases_employee_idx").on(t.tenantId, t.employeeId),
    check("lifecycle_cases_type_check", sql.raw(`type in (${inList(caseTypes)})`)),
    check("lifecycle_cases_status_check", sql.raw(`status in (${inList(caseStatuses)})`)),
    foreignKey({
      name: "lifecycle_cases_employee_fk",
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }),
  ],
);
