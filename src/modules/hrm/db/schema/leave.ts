// Leave types, policies, balances and requests [03 §5.4].
// FKs to core tables (tenants, users) are in the hand-written migration (hrm may not import core).
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  numeric,
  pgTable,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
  type PgTableExtraConfigValue,
} from "drizzle-orm/pg-core";
import { idPk, inList, tenantIdCol, timestamps, tstz } from "./columns";
import { employees, employmentTypes } from "./people";

export const accrualMethods = ["annual", "prorated"] as const;
export const leaveStatuses = ["pending", "approved", "rejected", "cancelled"] as const;
export const halfDayParts = ["first", "second"] as const;

export const leaveTypes = pgTable(
  "leave_types",
  {
    id: idPk(),
    tenantId: tenantIdCol(),
    name: text("name").notNull(),
    code: text("code").notNull(),
    paid: boolean("paid").notNull().default(true),
    accrualMethod: text("accrual_method", { enum: accrualMethods }).notNull().default("annual"),
    annualDays: numeric("annual_days", { precision: 4, scale: 1 }).notNull().default("0"),
    carryForwardMax: numeric("carry_forward_max", { precision: 4, scale: 1 }).notNull().default("0"),
    requiresDocumentAfterDays: smallint("requires_document_after_days"),
    halfDayAllowed: boolean("half_day_allowed").notNull().default(false),
    allowNegative: boolean("allow_negative").notNull().default(false),
    active: boolean("active").notNull().default(true),
    sortOrder: smallint("sort_order").notNull().default(0),
    ...timestamps(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("leave_types_tenant_id_id_key").on(t.tenantId, t.id),
    uniqueIndex("leave_types_tenant_code_uniq").on(t.tenantId, sql`lower(${t.code})`),
    check("leave_types_name_check", sql.raw(`char_length(name) between 1 and 60`)),
    check("leave_types_code_check", sql.raw(`code ~ '^[A-Za-z0-9_]{1,20}$'`)),
    check("leave_types_accrual_method_check", sql.raw(`accrual_method in (${inList(accrualMethods)})`)),
    check("leave_types_annual_days_check", sql.raw(`annual_days >= 0`)),
    check("leave_types_carry_forward_max_check", sql.raw(`carry_forward_max >= 0`)),
    check(
      "leave_types_requires_document_after_days_check",
      sql.raw(`requires_document_after_days is null or requires_document_after_days >= 0`),
    ),
  ],
);

export const leavePolicies = pgTable(
  "leave_policies",
  {
    id: idPk(),
    tenantId: tenantIdCol(),
    leaveTypeId: uuid("leave_type_id").notNull(),
    employmentType: text("employment_type", { enum: employmentTypes }),
    minTenureMonths: smallint("min_tenure_months").notNull().default(0),
    days: numeric("days", { precision: 4, scale: 1 }).notNull(),
    ...timestamps(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("leave_policies_tenant_id_id_key").on(t.tenantId, t.id),
    uniqueIndex("leave_policies_rule_uniq").on(
      t.tenantId,
      t.leaveTypeId,
      sql`coalesce(${t.employmentType}, '')`,
      t.minTenureMonths,
    ),
    check(
      "leave_policies_employment_type_check",
      sql.raw(`employment_type is null or employment_type in (${inList(employmentTypes)})`),
    ),
    check("leave_policies_min_tenure_months_check", sql.raw(`min_tenure_months >= 0`)),
    check("leave_policies_days_check", sql.raw(`days >= 0`)),
    foreignKey({
      name: "leave_policies_leave_type_fk",
      columns: [t.tenantId, t.leaveTypeId],
      foreignColumns: [leaveTypes.tenantId, leaveTypes.id],
    }),
  ],
);

export const leaveBalances = pgTable(
  "leave_balances",
  {
    id: idPk(),
    tenantId: tenantIdCol(),
    employeeId: uuid("employee_id").notNull(),
    leaveTypeId: uuid("leave_type_id").notNull(),
    year: smallint("year").notNull(),
    entitled: numeric("entitled", { precision: 5, scale: 1 }).notNull().default("0"),
    taken: numeric("taken", { precision: 5, scale: 1 }).notNull().default("0"),
    /** Manual HR adjustment; may be negative. */
    adjusted: numeric("adjusted", { precision: 5, scale: 1 }).notNull().default("0"),
    carried: numeric("carried", { precision: 5, scale: 1 }).notNull().default("0"),
    ...timestamps(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("leave_balances_tenant_id_id_key").on(t.tenantId, t.id),
    unique("leave_balances_employee_type_year_key").on(t.tenantId, t.employeeId, t.leaveTypeId, t.year),
    check("leave_balances_year_check", sql.raw(`year between 2000 and 2100`)),
    check("leave_balances_entitled_check", sql.raw(`entitled >= 0`)),
    check("leave_balances_taken_check", sql.raw(`taken >= 0`)),
    check("leave_balances_carried_check", sql.raw(`carried >= 0`)),
    foreignKey({
      name: "leave_balances_employee_fk",
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }),
    foreignKey({
      name: "leave_balances_leave_type_fk",
      columns: [t.tenantId, t.leaveTypeId],
      foreignColumns: [leaveTypes.tenantId, leaveTypes.id],
    }),
  ],
);

export const leaveRequests = pgTable(
  "leave_requests",
  {
    id: idPk(),
    tenantId: tenantIdCol(),
    employeeId: uuid("employee_id").notNull(),
    leaveTypeId: uuid("leave_type_id").notNull(),
    fromDate: date("from_date", { mode: "string" }).notNull(),
    toDate: date("to_date", { mode: "string" }).notNull(),
    halfDayPart: text("half_day_part", { enum: halfDayParts }),
    days: numeric("days", { precision: 4, scale: 1 }).notNull(),
    reason: text("reason"),
    status: text("status", { enum: leaveStatuses }).notNull().default("pending"),
    /** FKs to users in the custom migration. */
    decidedBy: uuid("decided_by"),
    decidedAt: tstz("decided_at"),
    decisionNote: text("decision_note"),
    cancelledBy: uuid("cancelled_by"),
    ...timestamps(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("leave_requests_tenant_id_id_key").on(t.tenantId, t.id),
    index("leave_requests_employee_from_idx").on(t.tenantId, t.employeeId, t.fromDate),
    index("leave_requests_status_idx").on(t.tenantId, t.status),
    check("leave_requests_dates_check", sql.raw(`to_date >= from_date`)),
    check("leave_requests_half_day_part_check", sql.raw(`half_day_part is null or half_day_part in (${inList(halfDayParts)})`)),
    check("leave_requests_half_day_single_check", sql.raw(`half_day_part is null or from_date = to_date`)),
    check("leave_requests_days_check", sql.raw(`days > 0`)),
    check("leave_requests_reason_check", sql.raw(`reason is null or char_length(reason) <= 500`)),
    check("leave_requests_status_check", sql.raw(`status in (${inList(leaveStatuses)})`)),
    foreignKey({
      name: "leave_requests_employee_fk",
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }),
    foreignKey({
      name: "leave_requests_leave_type_fk",
      columns: [t.tenantId, t.leaveTypeId],
      foreignColumns: [leaveTypes.tenantId, leaveTypes.id],
    }),
  ],
);
