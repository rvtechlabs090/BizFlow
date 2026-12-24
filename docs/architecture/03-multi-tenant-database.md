# 03 · Multi-Tenant Database Architecture

Status: **Draft for review** · Engine: PostgreSQL 16 · ORM: Drizzle (see 10-decision-log D-03)

## 1. Tenancy model

**Shared database, shared schema, `tenant_id` on every tenant-owned row, enforced by Row-Level Security (RLS).** No per-tenant database or schema.

Two table classes:

| Class | Examples | `tenant_id` | RLS |
|---|---|---|---|
| **Global** | `users`, `plans`, `permissions`, `platform_admins`, `tenants`, `statutory_rule_templates` | no (or is the PK) | no; access controlled in service layer and by DB grants |
| **Tenant-owned** | everything else | `NOT NULL`, FK → `tenants` | **yes, always** |

## 2. Database roles

| Role | Privileges | Used by |
|---|---|---|
| `bizos_migrator` | Owns schema, runs migrations | CI/deploy only |
| `bizos_app` | `SELECT/INSERT/UPDATE/DELETE` on tables; **no** `BYPASSRLS`, not owner, no DDL | web + worker |
| `bizos_readonly_reports` *(later)* | `SELECT` through RLS | report replica |

Table owner bypasses RLS, so tables are owned by `bizos_migrator`, and `ALTER TABLE … FORCE ROW LEVEL SECURITY` is set for safety.

## 3. RLS pattern

```sql
ALTER TABLE employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE employees FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON employees
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
```

- App sets context per transaction: `SELECT set_config('app.tenant_id', $1, true)` (`true` = transaction-local, so connection-pool reuse is safe).
- Unset context → `NULL` comparison → **no rows**, not an error that could be swallowed.
- A migration test enumerates all tables with a `tenant_id` column and fails CI if any lacks RLS + policy.
- A runtime integration test creates two tenants and tries cross-tenant reads/writes through every repository.

### Composite keys and FKs
Child tables reference parents with `(tenant_id, id)` composite FKs so a row can never point at another tenant's parent:

```sql
UNIQUE (tenant_id, id)                                    -- on parent
FOREIGN KEY (tenant_id, department_id) REFERENCES departments (tenant_id, id)  -- on child
```

### Support access
Platform staff have no policy bypass. A support session needs an active row in `support_access_grants` (approved by the tenant owner, expires, scoped, reason, audited). Only then does the service set `app.tenant_id` for that staff user, and every statement is audited with `acting_platform_user_id`.

## 4. Conventions

- PK: `uuid` (UUIDv7 for index locality), column `id`.
- Every table: `created_at`, `updated_at` (`timestamptz`), tenant tables add `created_by`, `updated_by` where meaningful.
- Soft delete (`archived_at`) for business entities; hard delete only for derived/temp data. Finalized payroll and audit logs are **never** deleted or updated.
- Money: `numeric(14,2)`; rates `numeric(9,6)`; quantities/hours `numeric(8,2)`.
- Enums: Postgres `text` + `CHECK` constraint (easier to evolve than native enums).
- Names: snake_case, plural tables. Indexes lead with `tenant_id`.
- Employee number unique per tenant: `UNIQUE (tenant_id, employee_no)`.

## 5. Table catalogue by domain

Columns shown are the important ones; common columns above are implied.

### 5.1 Platform (global)

| Table | Key columns |
|---|---|
| `tenants` | id, name, slug (unique), status (`pending/active/suspended/closed`), country, currency (`LKR`), timezone, created_at, closed_at |
| `plans` | id, code, name, price_monthly, price_annual, max_employees, max_users, max_branches, is_active |
| `plan_modules` | plan_id, module_code |
| `subscriptions` | id, tenant_id, plan_id, status (`trial/active/past_due/cancelled/expired`), period_start, period_end, trial_ends_at, cancel_at |
| `subscription_events` | id, subscription_id, type, payload, at (history; future payment gateway hooks) |
| `modules` | code (`core,hrm,attendance,payroll,crm,self_service,reports`), name, depends_on text[] |
| `tenant_modules` | tenant_id, module_code, enabled, enabled_at *(RLS)* |
| `permissions` | code (`hrm.employee.read`), module_code, description, supports_scope bool |
| `platform_admins` | user_id, platform_role (`super_admin/admin/support`), is_active |
| `platform_settings` | key, value jsonb |
| `system_notifications` | id, title, body, starts_at, ends_at, audience |
| `support_access_grants` | id, tenant_id, platform_user_id, reason, scope text[], granted_by_membership_id, starts_at, expires_at, revoked_at |
| `statutory_rule_templates` | see 5.7; platform-curated defaults tenants can adopt |

### 5.2 Identity & access

| Table | Key columns |
|---|---|
| `users` *(global)* | id, email (citext, unique), password_hash (argon2id), email_verified_at, name, status, failed_logins, locked_until, last_login_at, mfa_secret (nullable, later) |
| `sessions` *(global)* | id (hash of token), user_id, active_tenant_id, created_at, expires_at, last_seen_at, ip, user_agent, revoked_at |
| `email_tokens` *(global)* | id, user_id, purpose (`verify/reset/invite`), token_hash, expires_at, used_at |
| `memberships` | id, tenant_id, user_id, status (`invited/active/disabled`), employee_id nullable, invited_by, UNIQUE(tenant_id,user_id) |
| `roles` | id, tenant_id, key, name, is_system, description. UNIQUE(tenant_id,key) |
| `role_permissions` | tenant_id, role_id, permission_code, scope (`own/department/branch/all`) |
| `membership_roles` | tenant_id, membership_id, role_id |
| `invitations` | id, tenant_id, email, role_ids, token_hash, expires_at, accepted_at |
| `audit_logs` | id, tenant_id (nullable for platform events), actor_user_id, acting_as_support bool, action, entity_type, entity_id, before jsonb, after jsonb, ip, request_id, at. **Insert-only** (UPDATE/DELETE revoked) |
| `outbox_events` | id, tenant_id, type, payload, created_at, processed_at, attempts |
| `notifications` | id, tenant_id, membership_id, type, title, body, link, read_at, created_at (in-app; email goes through the job queue) |
| `rate_limits` | key, window_start, count |

Default system roles are **seeded per tenant on creation** by copying templates; tenants can edit permission sets of non-owner roles or add custom roles.

### 5.3 Organization & HRM

| Table | Key columns |
|---|---|
| `tenant_profiles` | tenant_id PK, legal_name, brn, address, phone, logo_file_id, epf_reg_no, etf_reg_no, tax_ref, fiscal_year_start |
| `branches` | id, tenant_id, name, address, is_head_office |
| `departments` | id, tenant_id, name, code, head_employee_id, parent_id, branch_id |
| `designations` | id, tenant_id, title, level, reports_to_designation_id |
| `employees` | id, tenant_id, employee_no, first_name, last_name, full_name, nic, dob, gender, marital_status, email, phone, address, photo_file_id, department_id, designation_id, branch_id, manager_employee_id, employment_type (`permanent/contract/probation/intern/casual`), joined_on, probation_ends_on, confirmed_on, status (`active/on_notice/resigned/terminated/retired`), left_on, bank_name, bank_branch, bank_account_no *(encrypted)* |
| `employee_emergency_contacts` | id, tenant_id, employee_id, name, relationship, phone |
| `employment_history` | id, tenant_id, employee_id, effective_on, change_type (`join/promotion/transfer/status/confirmation/exit`), from jsonb, to jsonb, note |
| `employee_documents` | id, tenant_id, employee_id, type, file_id, title, visible_to_employee |
| `files` | id, tenant_id, storage_key, original_name, mime, size, sha256, uploaded_by |
| `lifecycle_cases` | id, tenant_id, employee_id, type (`onboarding/resignation/termination/exit`), status, notice_date, last_working_day, reason, checklist jsonb |
| `leave_types` | id, tenant_id, name, code, paid bool, accrual_method, annual_days, carry_forward_max, requires_document_after_days, half_day_allowed |
| `leave_policies` | id, tenant_id, leave_type_id, applies_to (employment_type / tenure band), days, effective_from, effective_to |
| `leave_balances` | id, tenant_id, employee_id, leave_type_id, year, entitled, taken, adjusted, carried |
| `leave_requests` | id, tenant_id, employee_id, leave_type_id, from_date, to_date, half_day, days, reason, status (`pending/approved/rejected/cancelled`), decided_by, decided_at, decision_note |
| `holidays` | id, tenant_id, date, name, type (`public/mercantile/poya/company`) |
| `approval_steps` | generic multi-step approval log used by leave, overtime, payroll |

### 5.4 Attendance

| Table | Key columns |
|---|---|
| `shifts` | id, tenant_id, name, start_time, end_time, break_minutes, grace_minutes, is_overnight, working_days smallint[] |
| `shift_assignments` | id, tenant_id, employee_id, shift_id, effective_from, effective_to |
| `shift_rosters` | id, tenant_id, employee_id, date, shift_id (for rotational shifts) |
| `attendance_records` | id, tenant_id, employee_id, work_date, check_in_at, check_out_at, source (`web/manual/import`), status (`present/late/absent/leave/holiday/off/half_day`), late_minutes, early_minutes, worked_minutes, locked_for_payroll bool. UNIQUE(tenant_id,employee_id,work_date) |
| `attendance_corrections` | id, tenant_id, attendance_record_id, requested_by, old jsonb, new jsonb, reason, status, decided_by |
| `overtime_rules` | id, tenant_id, name, day_type (`weekday/off_day/holiday`), multiplier, min_minutes, rounding, effective_from, effective_to |
| `overtime_entries` | id, tenant_id, employee_id, work_date, minutes, rule_id, multiplier, status (`pending/approved/rejected`), decided_by, payroll_run_id nullable |

### 5.5 Payroll

| Table | Key columns |
|---|---|
| `pay_components` | id, tenant_id, code, name, type (`earning/deduction/employer_contribution`), calc_type (`fixed/percent_of/formula/attendance/manual`), taxable bool, epf_applicable bool, etf_applicable bool, is_active, display_order |
| `salary_structures` | id, tenant_id, employee_id, effective_from, effective_to, basic_salary, frequency, note. No overlap per employee (exclusion constraint) |
| `salary_structure_lines` | id, tenant_id, structure_id, component_id, amount or percent, base_component_id |
| `recurring_adjustments` | id, tenant_id, employee_id, component_id, amount, from_period, to_period (allowances, loan installments) |
| `loans` | id, tenant_id, employee_id, type (`loan/advance`), principal, installments, installment_amount, start_period, balance, status |
| `loan_repayments` | id, tenant_id, loan_id, payroll_run_item_id, amount |
| `payroll_periods` | id, tenant_id, year, month, start_date, end_date, pay_date, status (`open/closed`) |
| `payroll_runs` | id, tenant_id, period_id, run_no, status (`draft/calculated/submitted/approved/finalized/cancelled`), prepared_by, submitted_by, approved_by, finalized_by, timestamps, totals, **rules_snapshot jsonb**, **settings_snapshot jsonb**, checksum |
| `payroll_run_items` | id, tenant_id, run_id, employee_id, gross, total_deductions, net, employer_epf, employer_etf, paid_days, no_pay_days, **inputs_snapshot jsonb** |
| `payroll_run_lines` | id, tenant_id, item_id, component_id, kind, label, base_amount, rate, amount, rule_version_id |
| `payroll_adjustments` | id, tenant_id, employee_id, period_id, component_id, amount, reason, status, applied_run_id |
| `payslips` | id, tenant_id, run_item_id, reference (unique per tenant), generated_at, file_id, published_at |
| `payment_batches` | id, tenant_id, run_id, format, file_id, created_at |

Immutability: a trigger on `payroll_runs`, `payroll_run_items`, `payroll_run_lines`, `payslips` raises an exception on UPDATE/DELETE when the parent run is `finalized`.

### 5.6 CRM (Phase 5; reserved)

`customers`, `customer_contacts`, `customer_addresses`, `customer_categories`, `leads`, `lead_sources`, `pipelines`, `pipeline_stages`, `opportunities`, `activities` (notes, follow-ups, calls), `crm_notes`. All tenant-owned with RLS; they reference `employees`/`memberships` only by ID through the `core` module interface.

### 5.7 Statutory rules (configurable)

| Table | Key columns |
|---|---|
| `statutory_rule_sets` | id, tenant_id *(nullable = platform template)*, kind (`epf/etf/apit/stamp/other`), name, jurisdiction (`LK`), status (`draft/verified/retired`), verified_by, verified_on, source_ref |
| `statutory_rule_versions` | id, rule_set_id, effective_from, effective_to, method (`flat_percent/slab/table/formula`), params jsonb, employee_rate, employer_rate, min_threshold, max_threshold, eligibility jsonb, rounding_mode, notes |
| `statutory_slabs` | id, rule_version_id, from_amount, to_amount, rate, fixed_amount (for APIT bands) |

Rules:
- Calculation picks the version whose `[effective_from, effective_to]` contains the **period end date**.
- Platform templates are copied into the tenant on adoption, so a platform update never changes past or in-flight payroll without tenant action.
- Versions are never edited once used by a finalized run; create a new version instead (enforced).
- Templates ship as **unverified** until a qualified person marks them verified.

## 6. Indexing strategy

- Every tenant table: PK `(id)` plus most-used query index starting with `tenant_id`, e.g. `(tenant_id, department_id, status)`.
- Attendance: `(tenant_id, work_date)`, `(tenant_id, employee_id, work_date)` unique.
- Leave: `(tenant_id, employee_id, from_date)`, `(tenant_id, status)`.
- Payroll lines: `(tenant_id, run_id)`, `(tenant_id, item_id)`.
- Audit: `(tenant_id, entity_type, entity_id, at desc)`; consider monthly partitioning later.
- Search: `pg_trgm` GIN on `employees.full_name`, `employee_no`.

## 7. Sensitive data protection

| Field | Protection |
|---|---|
| Passwords | Argon2id |
| NIC, bank account numbers | Application-level encryption (AES-256-GCM, key from env/secret store, key id stored per row for rotation) |
| Documents | Stored outside web root; served only via authorization-checked route |
| Backups | Encrypted at rest off-site |
| Logs | No PII/secret values; request ids only |

## 8. Migration & data lifecycle

- Drizzle migrations, forward-only, reviewed in PR; destructive changes use expand/contract.
- Seeds: modules, permissions, plan templates, role templates, Sri Lankan holiday/leave/statutory **templates** (unverified).
- Tenant close: status `closed`, data retained for a configurable window, export offered, then purge job deletes by `tenant_id` (finalized payroll retained or exported per legal retention guidance, to be confirmed).
