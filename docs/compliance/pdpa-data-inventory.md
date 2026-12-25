# PDPA personal-data inventory (BizOS)

> **DRAFT FOR LEGAL REVIEW. This is not legal advice.** It is an engineering inventory of the personal data the BizOS schema stores, prepared to give counsel something concrete to review (risk G3, `docs/architecture/08-risk-register.md`). Every lawful basis, retention period, transfer position and data-subject-rights position below is a **candidate or proposal and is "to confirm with counsel"**. Nothing here has been reviewed by a lawyer or the Data Protection Authority guidance. Do not rely on it for compliance.

Status: Phase 2B draft, generated from the Drizzle schema at `src/modules/core/db/schema` and `src/modules/hrm/db/schema`. Last schema check: Phase 2B Task 9.

## 1. How this document is kept honest

A guard test (`src/lib/pdpaInventory.test.ts`, run by `npm test`) reads the Drizzle schema and the three machine-readable JSON blocks in section 7:

- `inventory` lists every personal-data column per table.
- `not_personal` lists the remaining columns of those tables, each with a reason (system keys and timestamps, mostly).
- `tables_no_personal_data` lists tables reviewed and judged to hold no personal data, each with a reason.

The test fails if a column or table exists in the schema but is in none of these blocks, if a block names a column or table that no longer exists, or if a column is both personal and not personal. Adding a column therefore forces someone to decide, in this file, whether it is personal data. The test checks structure only; it cannot judge whether a classification is right.

## 2. Vocabulary

Categories: **identity** (name, ids), **contact** (email, phone, address), **government id** (NIC), **financial** (bank details), **sensitive** (date of birth, gender, marital status), **employment** (role, dates, status, leave records), **health-adjacent** (leave type such as sick/medical plus free-text reasons and medical documents; may reveal health information even though no health column exists), **credential/security** (password hash, tokens, MFA), **technical** (IP address, user agent, request ids, audit before/after snapshots), **linkage** (pseudonymous ids that join to a person).

Lawful-basis candidates: contract (employment contract), legal obligation (statute, to be identified by counsel), legitimate interest, consent. All **to be confirmed by counsel**. Under the Sri Lanka Personal Data Protection Act No. 9 of 2022 the available grounds and any special treatment of particular categories must be confirmed by counsel; this draft makes no claim about them.

Retention figures are **proposals** to start the conversation (for example "employment + 6 years, confirm"). No retention or deletion job exists in the product today.

## 3. Cross-cutting facts (apply to every table below unless a row says otherwise)

| Topic | Current state (engineering fact) | Open question for counsel |
|---|---|---|
| Hosting / processors | Database and file storage on the deployer's infrastructure; the email provider (Phase 1 email flows, SMTP/provider chosen at deployment) receives recipient addresses and message content for verification, reset and invitation mails. | Which processors, under what agreements; role of BizOS (controller or processor) versus the customer business. |
| Cross-border transfer | Depends on where the deployer hosts and which email provider is used. Not controlled by the code. | Whether a transfer position or safeguards are required. |
| Tenant isolation | Tenant-owned tables use row level security keyed on the session tenant. `users`, `sessions`, `email_tokens`, `rate_limits`, `platform_*` are global (no tenant RLS) and are reached only through service code. | None. |
| Encryption | Only `employees.bank_account_no` is application-encrypted (AES, per-record AAD). NIC, date of birth, phone, address, leave reasons and files are stored in plain text/bytes; encryption at rest of the volume is a deployment matter. | Whether NIC/DOB/medical documents need field-level encryption. |
| Masking | The audit logger redacts keys: password, password_hash, token(_hash), secret, mfa_secret, authorization, cookie, bank_account_no, nic. It does **not** redact date of birth, phone, address, email, or free-text reasons. | Whether that is acceptable (gap G-AUD-1). |
| Erasure | There is **no erasure or anonymisation workflow**. Employees are exited (status, `left_on`), not deleted. Audit logs are insert-only by design. | What must be erasable, and what must be kept (G-ERA-1). |
| Export / access request | There is no data-subject export tool. HR can view the record in the UI; the Phase 2B HR reports and CSV exports deliberately exclude NIC, DOB and bank fields. | Required format and timing of access responses (G-EXP-1). |
| Rectification | HR (`hrm.employee.update`) can correct employee fields; history of changes is in `audit_logs`. Employees cannot yet edit their own record. | Whether self-service rectification is needed (G-RECT-1). |

## 4. Who can read what (permission codes)

| Data | Permission needed (scope) |
|---|---|
| Employee list/record, contact, employment, emergency contacts | `hrm.employee.read` (scoped: all/branch/department/own) |
| NIC, date of birth, bank details | `hrm.employee.sensitive.read` (unscoped), in addition to read |
| Documents and files | `hrm.document.read` (scoped); files served only through the document service |
| Lifecycle cases (resignation/termination reasons, exit notes) | `hrm.lifecycle.read` (scoped) |
| Leave requests, reasons, decision notes | `hrm.leave.read` (scoped); the applicant always sees their own via `hrm.leave.apply`; approvers via `hrm.leave.approve` (scoped) |
| Leave balances | `hrm.leave.read` (scoped), `hrm.leave.manage` (adjust) |
| Approval step notes | Same readers as the leave request they belong to |
| HR reports and exports | `hrm.report.read` (scoped); never include NIC/DOB/bank |
| Users, memberships, invitations | `core.user.read`, `core.user.invite`, `core.user.manage` |
| Audit log (actor, IP, before/after) | `core.audit.read` |
| Sessions, email tokens, rate limits, platform audit logs, platform admins | Not exposed to tenants; platform staff only |
| Outbox events | Not exposed in the UI; internal (processed by the event consumer) |

## 5. Per-table inventory

Column lists below are summaries; the exact column set is the JSON block in section 7. "Appears in" means UI (U), exports/reports (X), audit log (A), event outbox (O), emails (E).

### 5.1 Identity and access (core)

**users** (global). Columns: `email` (contact/identity), `name` (identity), `password_hash` (credential), `email_verified_at`, `status`, `failed_logins`, `locked_until`, `last_login_at` (technical/security), `mfa_secret` (credential, reserved, unused until Phase 7).
- Purpose: authentication and account administration. Basis candidate: contract / legitimate interest (security). Retention proposal: life of account + a period after closure, confirm.
- Readers: `core.user.read` (email, name, status). Hash and secret never displayed. Appears in: U, A (hash and secret redacted), E (email address).
- Masking: password hashed with Argon2id. Rights: access/rectification via account pages and `core.user.manage`; erasure not implemented (G-ERA-1); a user may belong to several tenants, so erasure scope needs counsel input.

**platform_admins** (global). `user_id`, `platform_role`, `is_active`: staff roles (employment/linkage). Purpose: platform operation. Readers: platform staff only. Retention: while staff, confirm.

**sessions** (global). `user_id`, `active_tenant_id` (linkage), `token_hash` (credential, SHA-256 of an opaque token), `ip` and `user_agent` (technical, personal data), `last_seen_at`, `expires_at`, `revoked_at`, `kind`.
- Purpose: keep users logged in, detect misuse. Basis candidate: legitimate interest (security). Retention proposal: expiry is 14 days absolute; no purge job exists today, so rows persist (gap G-RET-1; proposal: delete 30 days after expiry, confirm). Readers: not exposed in the UI. Rights: bulk-revoked on logout; erasure not implemented.

**email_tokens** (global). Listed in `tables_no_personal_data`: single-use hashed tokens with only a pseudonymous user link.

**rate_limits** (global). `key` embeds the client IP or email for login/registration throttling (for example `login:ip:<ip>`): technical personal data. Purpose: abuse prevention. Retention: short-lived counters; no purge job (G-RET-1).

**memberships** (tenant). `user_id`, `employee_id` (linkage between a login and an employee record), `invited_by`, `status`. Purpose: tenant access. Basis: contract. Readers: `core.user.read`. Appears in: U, A.

**invitations** (tenant). `email` (contact), `role_ids`, `token_hash` (credential), `employee_id` (linkage), `invited_by`, expiry/accepted timestamps. Purpose: invite staff to the tenant. Basis candidate: contract / legitimate interest. Retention proposal: expired or accepted invitations purged after 90 days, confirm (no job today). Readers: `core.user.invite`. Appears in: U, A, E (the invited address receives an email).

**tenant_profiles** (tenant). `legal_name`, `brn`, `address`, `phone`, `epf_reg_no`, `etf_reg_no`, `tax_ref`, `logo_file_id`. Business data; becomes personal data for a sole trader (to confirm with counsel). Readers: `core.tenant.read`.

### 5.2 Employees and people (hrm)

**employees** (tenant). Every non-system column is personal data of an employee:
- identity: `employee_no`, `first_name`, `last_name`, `full_name`; government id: `nic`; sensitive: `dob`, `gender`, `marital_status`; contact: `email`, `phone`, `address`, `photo_file_id` (photo, a file); employment: `department_id`, `designation_id`, `branch_id`, `manager_employee_id`, `employment_type`, `joined_on`, `probation_ends_on`, `confirmed_on`, `status`, `left_on`; financial: `bank_name`, `bank_branch`, `bank_account_no` (encrypted).
- Purpose: employment administration, payroll and statutory filings (later phases), leave. Basis candidates: contract; legal obligation for statutory records (to identify); legitimate interest for org charts; consent where optional (photo, marital status). All to confirm with counsel.
- Readers: see section 4. NIC/DOB/bank require `hrm.employee.sensitive.read`. A department manager sees only their department. Appears in: U, X (name/department/status only, no NIC/DOB/bank), A (NIC and bank number redacted; DOB, phone, address, email are not), O (employee ids in event payloads), E (name in invite mails).
- Retention proposal: employment + 6 years after `left_on`, confirm (no purge job; G-RET-1). NIC is unique per tenant (case-insensitive).
- Rights: access via HR; rectification via `hrm.employee.update`; erasure/anonymisation not implemented, and statutory retention likely overrides erasure for a period (G-ERA-1, to confirm with counsel).

**employee_emergency_contacts** (tenant). `name`, `relationship`, `phone` of **third parties** (not the employee), plus `employee_id`. Contact data of non-employees who have not dealt with the controller directly. Purpose: emergencies. Basis candidate: legitimate interest / consent of the employee on their behalf (confirm). Readers: `hrm.employee.read` (scoped). Retention: with the employee record or until the employee updates it. Rights: third parties have no self-service channel (gap G-3P-1).

**employment_history** (tenant). `employee_id`, `effective_on`, `change_type`, `from`/`to` (JSON snapshots of department, designation, status and similar), `note` (free text), `created_by`. Employment category; `note` is free text and could contain anything. Readers: `hrm.employee.read` (scoped). Retention: with the employee record. Appears in: U, A.

**employee_documents** (tenant). `employee_id`, `type` (NIC copy, contract, certificate, CV, other), `title`, `file_id`, `visible_to_employee`. The files hold government-id copies and possibly medical certificates (health-adjacent; no leave-document attachment exists yet). Readers: `hrm.document.read` (scoped); only `visible_to_employee` documents are shown to the employee at `own` scope. Retention: with the employee record, confirm.

**files** (tenant). Metadata for uploaded bytes: `storage_key`, `original_name` (can contain a person's name), `mime`, `size`, `sha256`, `uploaded_by`. The bytes live in the file storage directory (`FILE_STORAGE_DIR`) and are not encrypted by the application. Erasure of a file deletes the metadata row and bytes through the document service; there is no orphan sweep (G-RET-2).

**lifecycle_cases** (tenant). `employee_id`, `type`, `status`, `notice_date`, `last_working_day`, `reason` (free text, may describe dismissal or health reasons), `checklist`, `exit_status`, `completed_at`. Employment, potentially sensitive free text. Readers: `hrm.lifecycle.read` (scoped). Retention: with the employee record, confirm.

### 5.3 Leave (hrm, Phase 2B)

**leave_requests** (tenant). `employee_id`, `leave_type_id`, `from_date`, `to_date`, `half_day_part`, `days`, `status`: employment records. **`reason` (free text, max 500 chars) and `decision_note`** are free text written by the applicant and the approver; either may reveal health or family circumstances. The **leave type itself** (for example sick or medical) is **health-adjacent** because it discloses that the person was ill, even with no reason text. `decided_by`, `cancelled_by`: linkage to users.
- Purpose: running leave, balances, and later payroll/attendance inputs. Basis candidates: contract; legal obligation where leave records are statutory (to identify); health-adjacent content needs counsel's view (G-HLTH-1).
- Readers: applicant (own), approvers in scope (`hrm.leave.approve`), `hrm.leave.read` holders in scope, payroll roles with `hrm.leave.read` at `all`. Appears in: U, X (HR reports show leave type and days, not reason text, by design), A, O (`LeaveApproved`/`LeaveCancelled` events carry employee id, leave type code, dates, days).
- Retention proposal: employment + 6 years, confirm; reason text possibly shorter, confirm. Rights: access by applicant in UI; rectification by cancel and re-apply; erasure not implemented. Open question: whether sick-leave reason text should be collected at all (data minimisation).

**leave_balances** (tenant). `employee_id`, `leave_type_id`, `year`, `entitled`, `taken`, `adjusted`, `carried`: employment records; balances by type reveal sick-leave usage (health-adjacent by inference). Readers: `hrm.leave.read` (scoped), applicant own. Retention: with employee record, confirm.

**approval_steps** (tenant). `entity_type`, `entity_id`, `step_no`, `decision`, `decided_at`, `actor_user_id`, `actor_employee_id`, **`note`** (free text comment by the approver, same sensitivity as `decision_note`). Purpose: decision trail. Readers: same as the leave request. Retention: with the request. The log is append-only by service convention.

### 5.4 Logs and events

**audit_logs** (tenant, insert-only for the app role). `actor_user_id`, `acting_as_support` (technical, linkage), `action`, `entity_type`, `entity_id`, **`before` / `after`** (JSON snapshots of changed records, may contain any personal field that is not on the redaction list: names, DOB, phone, address, email, leave reasons), `ip`, `request_id`, `at`. Purpose: accountability and security. Basis candidate: legitimate interest / legal obligation (confirm). Readers: `core.audit.read`. Retention proposal: 1 to 7 years, confirm (no purge; the insert-only design conflicts with erasure requests, G-ERA-1 and G-AUD-1). Rights: needs a counsel decision on pseudonymising actor and snapshot fields on erasure.

**platform_audit_logs** (global). Platform staff `actor_user_id`, `ip`, `after` snapshot of tenant-level actions. Readers: platform staff only. Retention: as audit_logs, confirm.

**outbox_events** (tenant). `type`, `payload` (JSON; for HRM events contains employee ids, leave dates and days; **no names, NIC, DOB or bank data by design**), `processed_at`, `attempts`. Purpose: reliable internal event delivery. Readers: internal only. Retention proposal: purge processed events after 30 days, confirm (no job today; G-RET-1).

## 6. Known gaps (engineering, for the legal review agenda)

| Id | Gap |
|---|---|
| G-ERA-1 | No erasure/anonymisation workflow for employees, users, leave records or logs. Audit logs are insert-only. |
| G-EXP-1 | No data-subject access/export tool. |
| G-RECT-1 | No employee self-service rectification. |
| G-RET-1 | No retention or purge jobs (sessions, rate limits, invitations, outbox, audit, exited employees). |
| G-RET-2 | No orphaned-file sweep for storage bytes. |
| G-AUD-1 | Audit snapshots redact only a fixed key list (not DOB, phone, address, email, free-text reasons). |
| G-HLTH-1 | Leave type and reason text are health-adjacent; no special handling, restricted visibility or minimisation beyond scope rules and the 500-char limit. `requires_document_after_days` is stored but not enforced, and no medical-document attachment exists on leave. |
| G-3P-1 | Emergency contacts are third parties with no notice or rights channel. |
| G-ENC-1 | Field-level encryption only for the bank account number. |
| G-NTC-1 | No privacy notice or consent capture flow in the product. |

## 7. Machine-readable inventory (read by the guard test; keep valid JSON)

Personal-data columns per table (database column names):

```json inventory
{
  "users": [
    "email",
    "name",
    "password_hash",
    "email_verified_at",
    "status",
    "failed_logins",
    "locked_until",
    "last_login_at",
    "mfa_secret"
  ],
  "platform_admins": [
    "user_id",
    "platform_role",
    "is_active"
  ],
  "sessions": [
    "user_id",
    "active_tenant_id",
    "token_hash",
    "kind",
    "expires_at",
    "last_seen_at",
    "ip",
    "user_agent",
    "revoked_at"
  ],
  "rate_limits": [
    "key"
  ],
  "memberships": [
    "user_id",
    "employee_id",
    "invited_by",
    "status"
  ],
  "invitations": [
    "email",
    "role_ids",
    "token_hash",
    "expires_at",
    "accepted_at",
    "invited_by",
    "employee_id"
  ],
  "tenant_profiles": [
    "legal_name",
    "brn",
    "address",
    "phone",
    "epf_reg_no",
    "etf_reg_no",
    "tax_ref",
    "logo_file_id"
  ],
  "audit_logs": [
    "actor_user_id",
    "acting_as_support",
    "action",
    "entity_type",
    "entity_id",
    "before",
    "after",
    "ip",
    "request_id",
    "at"
  ],
  "platform_audit_logs": [
    "actor_user_id",
    "action",
    "entity_type",
    "entity_id",
    "after",
    "ip",
    "at"
  ],
  "outbox_events": [
    "type",
    "payload",
    "processed_at",
    "attempts"
  ],
  "files": [
    "storage_key",
    "original_name",
    "mime",
    "size",
    "sha256",
    "uploaded_by"
  ],
  "employees": [
    "employee_no",
    "first_name",
    "last_name",
    "full_name",
    "nic",
    "dob",
    "gender",
    "marital_status",
    "email",
    "phone",
    "address",
    "photo_file_id",
    "department_id",
    "designation_id",
    "branch_id",
    "manager_employee_id",
    "employment_type",
    "joined_on",
    "probation_ends_on",
    "confirmed_on",
    "status",
    "left_on",
    "bank_name",
    "bank_branch",
    "bank_account_no"
  ],
  "employee_emergency_contacts": [
    "employee_id",
    "name",
    "relationship",
    "phone"
  ],
  "employment_history": [
    "employee_id",
    "effective_on",
    "change_type",
    "from",
    "to",
    "note",
    "created_by"
  ],
  "employee_documents": [
    "employee_id",
    "type",
    "file_id",
    "title",
    "visible_to_employee"
  ],
  "lifecycle_cases": [
    "employee_id",
    "type",
    "status",
    "notice_date",
    "last_working_day",
    "reason",
    "checklist",
    "completed_at",
    "exit_status"
  ],
  "leave_balances": [
    "employee_id",
    "leave_type_id",
    "year",
    "entitled",
    "taken",
    "adjusted",
    "carried"
  ],
  "leave_requests": [
    "employee_id",
    "leave_type_id",
    "from_date",
    "to_date",
    "half_day_part",
    "days",
    "reason",
    "status",
    "decided_by",
    "decided_at",
    "decision_note",
    "cancelled_by"
  ],
  "approval_steps": [
    "entity_type",
    "entity_id",
    "step_no",
    "actor_user_id",
    "actor_employee_id",
    "decision",
    "note",
    "decided_at"
  ]
}
```

Remaining columns of the same tables, each with a reason they are not personal data:

```json not_personal
{
  "users": {
    "id": "system key",
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  },
  "platform_admins": {
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  },
  "sessions": {
    "id": "system key",
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  },
  "rate_limits": {
    "window_start": "counter window, no identity",
    "count": "counter value",
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  },
  "memberships": {
    "id": "system key",
    "tenant_id": "tenant partition key",
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  },
  "invitations": {
    "id": "system key",
    "tenant_id": "tenant partition key",
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  },
  "tenant_profiles": {
    "tenant_id": "tenant partition key",
    "fiscal_year_start": "business setting",
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  },
  "audit_logs": {
    "id": "system key",
    "tenant_id": "tenant partition key"
  },
  "platform_audit_logs": {
    "id": "system key"
  },
  "outbox_events": {
    "id": "system key",
    "tenant_id": "tenant partition key",
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  },
  "files": {
    "id": "system key",
    "tenant_id": "tenant partition key",
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  },
  "employees": {
    "id": "system key",
    "tenant_id": "tenant partition key",
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  },
  "employee_emergency_contacts": {
    "id": "system key",
    "tenant_id": "tenant partition key",
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  },
  "employment_history": {
    "id": "system key",
    "tenant_id": "tenant partition key",
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  },
  "employee_documents": {
    "id": "system key",
    "tenant_id": "tenant partition key",
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  },
  "lifecycle_cases": {
    "id": "system key",
    "tenant_id": "tenant partition key",
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  },
  "leave_balances": {
    "id": "system key",
    "tenant_id": "tenant partition key",
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  },
  "leave_requests": {
    "id": "system key",
    "tenant_id": "tenant partition key",
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  },
  "approval_steps": {
    "id": "system key",
    "tenant_id": "tenant partition key",
    "created_at": "system timestamp",
    "updated_at": "system timestamp"
  }
}
```

Tables reviewed and judged to hold no personal data (reason required; counsel may disagree):

```json tables_no_personal_data
{
  "tenants": "organisation record (name, slug, country, currency, timezone, status); a sole trader's trading name may identify an individual, to confirm with counsel",
  "plans": "platform price list",
  "modules": "platform module catalogue",
  "plan_modules": "platform plan-to-module mapping",
  "permissions": "platform permission catalogue",
  "subscriptions": "tenant plan and billing periods, no individual",
  "tenant_modules": "tenant module switches",
  "email_tokens": "single-use hashed verify/reset tokens; only a pseudonymous user_id link, no readable personal data",
  "branches": "business premises name and address (business, not individual); to confirm for home-based businesses",
  "roles": "role names and descriptions",
  "role_permissions": "role to permission grants",
  "membership_roles": "pseudonymous membership to role link",
  "departments": "organisation structure; head_employee_id is a pseudonymous link to an employee",
  "designations": "job title catalogue",
  "hrm_counters": "employee number counters",
  "leave_types": "tenant leave configuration",
  "leave_policies": "tenant entitlement rules",
  "holidays": "tenant holiday calendar",
  "hrm_settings": "weekly-off days setting"
}
```
