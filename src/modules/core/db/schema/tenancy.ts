// Tenant-owned organization and access tables [03 §5.2-5.3]. Every table here has RLS (rls.ts).
// Parents expose UNIQUE (tenant_id, id); children reference them with composite FKs so a row can
// never point at another tenant's parent [03 §3].
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { citext, idPk, inList, tenantIdCol, timestamps, tstz } from "./columns";
import { permissions, tenants } from "./platform";
import { users } from "./identity";

export const membershipStatuses = ["invited", "active", "disabled"] as const;
export const scopes = ["own", "department", "branch", "all"] as const;

export const tenantProfiles = pgTable(
  "tenant_profiles",
  {
    tenantId: uuid("tenant_id")
      .primaryKey()
      .references(() => tenants.id),
    legalName: text("legal_name"),
    brn: text("brn"),
    address: text("address"),
    phone: text("phone"),
    /** FK to `files` added when that table arrives. */
    logoFileId: uuid("logo_file_id"),
    epfRegNo: text("epf_reg_no"),
    etfRegNo: text("etf_reg_no"),
    taxRef: text("tax_ref"),
    /** Month (1-12) the fiscal year starts; Sri Lanka uses April. */
    fiscalYearStart: smallint("fiscal_year_start").notNull().default(4),
    ...timestamps(),
  },
  () => [
    check(
      "tenant_profiles_fiscal_year_start_check",
      sql`fiscal_year_start between 1 and 12`,
    ),
  ],
);

export const branches = pgTable(
  "branches",
  {
    id: idPk(),
    tenantId: tenantIdCol().references(() => tenants.id),
    name: text("name").notNull(),
    address: text("address"),
    isHeadOffice: boolean("is_head_office").notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    unique("branches_tenant_id_id_key").on(t.tenantId, t.id),
    uniqueIndex("branches_one_head_office_idx")
      .on(t.tenantId)
      .where(sql`is_head_office`),
  ],
);

export const memberships = pgTable(
  "memberships",
  {
    id: idPk(),
    tenantId: tenantIdCol().references(() => tenants.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    status: text("status", { enum: membershipStatuses })
      .notNull()
      .default("invited"),
    /** Employee link; FK to employees added in Phase 2. */
    employeeId: uuid("employee_id"),
    invitedBy: uuid("invited_by").references(() => users.id),
    ...timestamps(),
  },
  (t) => [
    unique("memberships_tenant_id_id_key").on(t.tenantId, t.id),
    // One membership per user per tenant (so at most one non-disabled one). A disabled member is
    // re-activated rather than re-inserted.
    unique("memberships_tenant_id_user_id_key").on(t.tenantId, t.userId),
    index("memberships_user_id_idx").on(t.userId),
    // One employee <-> at most one login per tenant.
    uniqueIndex("memberships_tenant_employee_uniq")
      .on(t.tenantId, t.employeeId)
      .where(sql`${t.employeeId} is not null`),
    check(
      "memberships_status_check",
      sql.raw(`status in (${inList(membershipStatuses)})`),
    ),
  ],
);

export const roles = pgTable(
  "roles",
  {
    id: idPk(),
    tenantId: tenantIdCol().references(() => tenants.id),
    key: text("key").notNull(),
    name: text("name").notNull(),
    isSystem: boolean("is_system").notNull().default(false),
    description: text("description"),
    ...timestamps(),
  },
  (t) => [
    unique("roles_tenant_id_id_key").on(t.tenantId, t.id),
    unique("roles_tenant_id_key_key").on(t.tenantId, t.key),
  ],
);

export const rolePermissions = pgTable(
  "role_permissions",
  {
    tenantId: tenantIdCol(),
    roleId: uuid("role_id").notNull(),
    permissionCode: text("permission_code")
      .notNull()
      .references(() => permissions.code),
    scope: text("scope", { enum: scopes }).notNull(),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.roleId, t.permissionCode] }),
    foreignKey({
      name: "role_permissions_role_fk",
      columns: [t.tenantId, t.roleId],
      foreignColumns: [roles.tenantId, roles.id],
    }).onDelete("cascade"),
    check(
      "role_permissions_scope_check",
      sql.raw(`scope in (${inList(scopes)})`),
    ),
  ],
);

export const membershipRoles = pgTable(
  "membership_roles",
  {
    tenantId: tenantIdCol(),
    membershipId: uuid("membership_id").notNull(),
    roleId: uuid("role_id").notNull(),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.membershipId, t.roleId] }),
    foreignKey({
      name: "membership_roles_membership_fk",
      columns: [t.tenantId, t.membershipId],
      foreignColumns: [memberships.tenantId, memberships.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "membership_roles_role_fk",
      columns: [t.tenantId, t.roleId],
      foreignColumns: [roles.tenantId, roles.id],
    }).onDelete("cascade"),
    index("membership_roles_tenant_id_role_id_idx").on(t.tenantId, t.roleId),
  ],
);

export const invitations = pgTable(
  "invitations",
  {
    id: idPk(),
    tenantId: tenantIdCol().references(() => tenants.id),
    email: citext("email").notNull(),
    /** Role ids granted on acceptance; validated against `roles` in the service (arrays can't FK). */
    roleIds: uuid("role_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: tstz("expires_at").notNull(),
    acceptedAt: tstz("accepted_at"),
    invitedBy: uuid("invited_by").references(() => users.id),
    /** Employee to link on acceptance (FK to employees comes with the HRM schema). */
    employeeId: uuid("employee_id"),
    ...timestamps(),
  },
  (t) => [
    unique("invitations_tenant_id_id_key").on(t.tenantId, t.id),
    index("invitations_tenant_id_email_idx").on(t.tenantId, t.email),
  ],
);
