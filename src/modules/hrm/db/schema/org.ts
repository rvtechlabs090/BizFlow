// Organisation structure: departments and designations [03 §5.3].
// FKs to core tables (tenants, branches) are in the hand-written migration (hrm may not import core).
import { foreignKey, index, integer, pgTable, text, unique, uniqueIndex, uuid, type PgTableExtraConfigValue } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { idPk, tenantIdCol, timestamps } from "./columns";
import { employees } from "./people";

export const departments = pgTable(
  "departments",
  {
    id: idPk(),
    tenantId: tenantIdCol(),
    name: text("name").notNull(),
    code: text("code"),
    parentId: uuid("parent_id"),
    headEmployeeId: uuid("head_employee_id"),
    branchId: uuid("branch_id"),
    ...timestamps(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("departments_tenant_id_id_key").on(t.tenantId, t.id),
    uniqueIndex("departments_tenant_name_uniq").on(t.tenantId, sql`lower(${t.name})`),
    index("departments_tenant_parent_idx").on(t.tenantId, t.parentId),
    foreignKey({
      name: "departments_parent_fk",
      columns: [t.tenantId, t.parentId],
      foreignColumns: [t.tenantId, t.id],
    }),
    foreignKey({
      name: "departments_head_fk",
      columns: [t.tenantId, t.headEmployeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }),
  ],
);

export const designations = pgTable(
  "designations",
  {
    id: idPk(),
    tenantId: tenantIdCol(),
    title: text("title").notNull(),
    level: integer("level"),
    reportsToDesignationId: uuid("reports_to_designation_id"),
    ...timestamps(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("designations_tenant_id_id_key").on(t.tenantId, t.id),
    uniqueIndex("designations_tenant_title_uniq").on(t.tenantId, sql`lower(${t.title})`),
    foreignKey({
      name: "designations_reports_to_fk",
      columns: [t.tenantId, t.reportsToDesignationId],
      foreignColumns: [t.tenantId, t.id],
    }),
  ],
);
