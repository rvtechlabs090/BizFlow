// Employees [03 §5.3]. Sensitive columns: nic, dob, bank_*; bank_account_no holds ciphertext.
import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, pgTable, text, unique, uniqueIndex, uuid, type PgTableExtraConfigValue } from "drizzle-orm/pg-core";
import { idPk, inList, tenantIdCol, timestamps } from "./columns";
import { departments, designations } from "./org";

export const employeeStatuses = ["active", "on_notice", "resigned", "terminated", "retired"] as const;
export const employmentTypes = ["permanent", "contract", "probation", "intern", "casual"] as const;
export const genders = ["male", "female", "other"] as const;
export const maritalStatuses = ["single", "married", "divorced", "widowed"] as const;

export const employees = pgTable(
  "employees",
  {
    id: idPk(),
    tenantId: tenantIdCol(),
    employeeNo: text("employee_no").notNull(),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    fullName: text("full_name").notNull(),
    nic: text("nic"),
    dob: date("dob", { mode: "string" }),
    gender: text("gender", { enum: genders }),
    maritalStatus: text("marital_status", { enum: maritalStatuses }),
    email: text("email"),
    phone: text("phone"),
    address: text("address"),
    photoFileId: uuid("photo_file_id"),
    departmentId: uuid("department_id"),
    designationId: uuid("designation_id"),
    branchId: uuid("branch_id"),
    managerEmployeeId: uuid("manager_employee_id"),
    employmentType: text("employment_type", { enum: employmentTypes }).notNull(),
    joinedOn: date("joined_on", { mode: "string" }).notNull(),
    probationEndsOn: date("probation_ends_on", { mode: "string" }),
    confirmedOn: date("confirmed_on", { mode: "string" }),
    status: text("status", { enum: employeeStatuses }).notNull().default("active"),
    leftOn: date("left_on", { mode: "string" }),
    bankName: text("bank_name"),
    bankBranch: text("bank_branch"),
    /** Ciphertext (encryptField, aad "<tenantId>:employee:<employeeId>"). */
    bankAccountNo: text("bank_account_no"),
    ...timestamps(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("employees_tenant_id_id_key").on(t.tenantId, t.id),
    unique("employees_tenant_employee_no_key").on(t.tenantId, t.employeeNo),
    uniqueIndex("employees_tenant_nic_uniq")
      .on(t.tenantId, sql`lower(${t.nic})`)
      .where(sql`${t.nic} is not null`),
    index("employees_tenant_department_idx").on(t.tenantId, t.departmentId),
    index("employees_tenant_status_idx").on(t.tenantId, t.status),
    check("employees_status_check", sql.raw(`status in (${inList(employeeStatuses)})`)),
    check("employees_employment_type_check", sql.raw(`employment_type in (${inList(employmentTypes)})`)),
    check("employees_gender_check", sql.raw(`gender is null or gender in (${inList(genders)})`)),
    check(
      "employees_marital_status_check",
      sql.raw(`marital_status is null or marital_status in (${inList(maritalStatuses)})`),
    ),
    check("employees_left_on_check", sql`${t.leftOn} is null or ${t.leftOn} >= ${t.joinedOn}`),
    check("employees_not_own_manager_check", sql`${t.managerEmployeeId} <> ${t.id}`),
    foreignKey({
      name: "employees_department_fk",
      columns: [t.tenantId, t.departmentId],
      foreignColumns: [departments.tenantId, departments.id],
    }),
    foreignKey({
      name: "employees_designation_fk",
      columns: [t.tenantId, t.designationId],
      foreignColumns: [designations.tenantId, designations.id],
    }),
    foreignKey({
      name: "employees_manager_fk",
      columns: [t.tenantId, t.managerEmployeeId],
      foreignColumns: [t.tenantId, t.id],
    }),
  ],
);

export const employeeEmergencyContacts = pgTable(
  "employee_emergency_contacts",
  {
    id: idPk(),
    tenantId: tenantIdCol(),
    employeeId: uuid("employee_id").notNull(),
    name: text("name").notNull(),
    relationship: text("relationship").notNull(),
    phone: text("phone").notNull(),
    ...timestamps(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("employee_emergency_contacts_tenant_id_id_key").on(t.tenantId, t.id),
    index("employee_emergency_contacts_employee_idx").on(t.tenantId, t.employeeId),
    foreignKey({
      name: "employee_emergency_contacts_employee_fk",
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }),
  ],
);
