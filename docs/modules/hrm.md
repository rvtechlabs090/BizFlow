# Module: hrm (Phase 2A: Organisation and People)

Status: **Implemented (Phase 2A)** · Code: `src/modules/hrm` (on top of `core`). Leave, holidays, approvals, the event consumer, HR reports and the PDPA inventory are Phase 2B and not built.

PDPA personal-data inventory (draft for legal review, guarded by `src/lib/pdpaInventory.test.ts`): [docs/compliance/pdpa-data-inventory.md](../compliance/pdpa-data-inventory.md)

Everything below was derived from the code and the Phase 2A plan; when code and this page disagree, the code wins and this page is a bug.

## 1. Purpose and boundaries

A business keeps its people in BizOS: departments and designations, employee records with job history, a photo and documents, lifecycle cases (onboarding, probation confirmation, resignation, termination), an optional link between an employee and a login, and CSV import. All of it is scope-aware (a department manager sees only their department) and audited.

- `hrm` imports only `core` (through `@/modules/core`); it never imports `attendance|payroll|crm|reports|platform` (depcheck rule `hrm-imports-only-core`). Only `repo/` and `db/` touch Drizzle tables.
- `core` never imports `hrm` and never queries HRM tables. The two meet through the **context enricher** registry (core doc, section 12) and the employee-link primitives.
- Every service starts with `assertModule(ctx, "hrm")` then `assertPermission(ctx, code)`. Rows outside the caller's scope are `NotFoundError` (404), never 403.
- English only; UI follows the Phase 1 patterns (`getCtxOrRedirect`, `runAction`/`friendlyFailure`, `orForbidden`, `ActionForm`, `DataTable`, `ConfirmDialog`, `EmptyState`).

## 2. Tables

All tenant-owned, FORCE RLS, composite tenant FKs `(tenant_id, x_id)`, each parent exposes `UNIQUE (tenant_id, id)`. Ids are UUIDv7. Enums are `text` plus CHECK. Drizzle schema lives in `src/modules/hrm/db/schema/*`; FKs to core tables (`tenants`, `branches`, `files`, `memberships`) are in the hand-written migrations `0008_hrm_schema.sql` / `0009_hrm_rls_fks.sql` [P1].

| Table | Purpose |
|---|---|
| `departments` | Name (unique per tenant, case-insensitive), optional code, `parent_id` (tree), `head_employee_id`, optional `branch_id` |
| `designations` | Job titles (unique per tenant, case-insensitive), optional `level` 0-99, `reports_to_designation_id` |
| `employees` | The person: `employee_no` (unique per tenant), names, contact, `status` (`active/on_notice/resigned/terminated/retired`), `employment_type` (`permanent/contract/probation/intern/casual`), department/designation/branch/manager, `joined_on`, `probation_ends_on`, `confirmed_on`, `left_on`, `photo_file_id`, sensitive columns (`nic`, `dob`, `bank_name`, `bank_branch`, `bank_account_no` encrypted); NIC unique per tenant when set; no self-manager CHECK |
| `employee_emergency_contacts` | Per employee |
| `employment_history` | Append-only job history: `join/promotion/transfer/status/confirmation/exit` with from/to snapshots |
| `employee_documents` | Document metadata (`nic_copy/contract/certificate/cv/other`), `visible_to_employee`, link to `files` |
| `lifecycle_cases` | Onboarding/resignation/termination cases with JSON checklist, notice date, last working day, status `open/completed/cancelled`, `exit_status` |
| `hrm_counters` | Per-tenant atomic counter for employee numbers |

Core additions used by hrm: `files` (section 12 of the core doc), `memberships.employee_id` (partial unique index: one login per employee), `invitations.employee_id`.

## 3. Permissions and role templates

All codes have `moduleCode: "hrm"`. Only the ones marked scoped have `supportsScope: true`.

| Code | Scoped | Meaning |
|---|---|---|
| `hrm.department.read` / `.manage` | no | View / create, edit, delete departments |
| `hrm.designation.read` / `.manage` | no | Same for designations |
| `hrm.employee.read` | yes | List and open employees |
| `hrm.employee.create` | no | Create employees |
| `hrm.employee.update` | yes | Edit employees, photo, emergency contacts, link logins (also needs `core.user.manage` and `hrm.employee.sensitive.read`) |
| `hrm.employee.sensitive.read` | no | NIC, date of birth, bank details; NIC/DOB on import |
| `hrm.employee.import` | no | CSV import |
| `hrm.document.read` / `.manage` | yes | View / upload and delete documents |
| `hrm.lifecycle.read` / `.manage` | yes | View / run cases |

Template mapping (`core/authz/roleTemplates.ts`, pinned by `tests/integration/permission-matrix.test.ts`):

| Role | Grants |
|---|---|
| `owner` | every code, `all` |
| `business_admin` | every code, `all` (everything except `core.tenant.manage` overall) |
| `hr_manager` | every hrm code, `all` |
| `hr_officer` | employee read/create/update/sensitive.read, document read/manage, lifecycle read/manage, department read, designation read; all at `all`. No import, no org manage |
| `department_manager` | `hrm.employee.read` at `department`; department and designation read at `all` |
| `employee` | `hrm.employee.read` and `hrm.document.read` at `own`; department and designation read |
| `payroll_manager` | `hrm.employee.read`, `hrm.employee.sensitive.read` (`all`) |
| `payroll_officer` | `hrm.employee.read` (`all`) |
| other templates | dashboard only |

**Existing tenants** get the new codes with `npm run db:backfill-roles` (section 11).

## 4. Scope semantics

Scope per permission is `all | branch | department | own`. The request context carries `employeeId` (from the membership link), `departmentIds` and `branchIds` (from the hrm enricher) [P2].

- `own`: the caller's own employee record.
- `department`: departments the caller **heads**, their descendants, and the caller's own department.
- `branch`: the caller's own branch.
- A login with **no linked employee** sees nothing at `own`/`department`/`branch` scope (fail closed).
- Out-of-scope reads, writes and downloads are 404. NIC/DOB/bank stay hidden for a department manager even inside their department.
- The enricher result is cached with the permission bundle (60 s TTL, per process). Department, head and employee mutations invalidate the tenant cache.

## 5. Sensitive fields

`nic`, `dob`, `bank_name`, `bank_branch`, `bank_account_no` are returned only to a holder of `hrm.employee.sensitive.read`, or when reading **one's own** record; otherwise the value is `null` and the detail carries `sensitiveHidden: true`. `bank_account_no` is encrypted at rest with `encryptField(plain, { aad: "<tenantId>:employee:<employeeId>" })`, and never appears in lists, audit rows or logs (the audit redactor masks `bankAccountNo` and `nic`).

## 6. Services (public API, `src/modules/hrm/index.ts`)

| Area | Exports | Permission |
|---|---|---|
| Departments | `listDepartments`, `listDepartmentHeadOptions`, `createDepartment`, `updateDepartment`, `deleteDepartment` | read: `hrm.department.read`; writes: `hrm.department.manage`. Cycles are `DEPARTMENT_CYCLE`; delete only when unused (`DEPARTMENT_NOT_EMPTY`) [P8] |
| Designations | `listDesignations`, `createDesignation`, `updateDesignation`, `deleteDesignation` | read / manage likewise; `DESIGNATION_CYCLE`, `DESIGNATION_IN_USE` |
| Employees | `listEmployees`, `getEmployee`, `createEmployee`, `updateEmployee`, `addEmergencyContact`, `removeEmergencyContact`, `listEmploymentHistory`, `nextEmployeeNumber` | `hrm.employee.read/create/update` (scoped) |
| Photo and documents | `setEmployeePhoto`, `removeEmployeePhoto`, `openEmployeePhoto`, `uploadDocument`, `listDocuments`, `openDocument`, `deleteDocument` | photo: employee read/update; documents: `hrm.document.read/manage` (scoped) |
| Lifecycle | `startLifecycleCase`, `toggleChecklistItem`, `completeLifecycleCase`, `cancelLifecycleCase`, `confirmProbation`, `listLifecycleCases` | `hrm.lifecycle.read/manage` (scoped) |
| Login link | `linkEmployeeLogin`, `unlinkEmployeeLogin`, `inviteEmployeeLogin`, `getEmployeeLoginState` | Link and invite: `hrm.employee.update` on that employee **and** `core.user.manage` **and** `hrm.employee.sensitive.read` (invite also `core.user.invite`). Unlink: `hrm.employee.update` and `core.user.manage` only. The `department_manager` and `employee` templates lack `sensitive.read`, so they cannot link or invite |
| Import | `previewEmployeeImport`, `commitEmployeeImport`, `getEmployeeImportTemplate` | `hrm.employee.import` + `hrm.employee.create` (+ see section 9) |
| Context | `hrmContextEnricher` | registered in `src/app/_lib/bootstrap.ts` |

Routes (permission-checked handlers): `GET /api/hrm/employees/[id]/photo`, `GET /api/hrm/documents/[id]`, `GET /api/hrm/import-template`.

### Employee rules

- Employee number: `EMP-0001` style, generated per tenant by an atomic counter (`hrm_counters`); HR may supply their own (1-30 chars `[A-Za-z0-9._/-]`, unique per tenant, `EMPLOYEE_NO_TAKEN`). NIC unique per tenant (`NIC_TAKEN`).
- Dates (`dob`, joined, left, probation, confirmed) are `date` columns handled as `YYYY-MM-DD` strings with no timezone conversion; "today" is computed in the tenant's timezone (default `Asia/Colombo`).
- **Plan limit:** creating or importing an employee fails with `ConflictError("PLAN_LIMIT")` when the count of `active|on_notice` employees would exceed `plans.max_employees` (null = unlimited). For import it is raised **on commit** (not at preview).
- **Manager chain:** a cycle (A manages B manages A, or self-manager) is `MANAGER_CYCLE`; the chain is capped at **20 levels** (`MANAGER_DEPTH`).
- **Locking order (standing ruling):** employee create/update/import/exit take the per-tenant **employees advisory lock first** (`lockTenantKey(.., "employees")`), then the **departments lock** (`lockTenantScope(.., "departments")`) where a department is touched. Department and designation writes take their own lock. Always acquire in this order to avoid deadlocks (lifecycle completion and CSV import follow the same order).
- Rehire creates a **new** employee record (new number); there is no reinstatement [P5]. Exited employees are read-only except documents.
- Hard delete is not offered; exit instead [P8].

## 7. Files, photos and documents

- Allowed: PDF, PNG, JPEG, WebP, validated by **magic bytes** only (declared MIME and extension are ignored). No Office files [P7].
- Limits: documents `FILE_MAX_BYTES` (default 5 242 880, max 26 214 400); photos 2 097 152. Zero-byte files are rejected.
- Storage: local disk under `FILE_STORAGE_DIR` (default `./storage`, git-ignored), key `<tenantId>/<yyyy>/<uuid>`, never the original name. Original names are sanitised to a basename for display only.
- **Serving:** only through permission-checked route handlers, with `Content-Disposition: attachment` (photos: `inline`), `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`. Another tenant's file id is a 404.
- **Hidden documents:** a document with `visible_to_employee = false` is unreachable at `own` scope, and for anyone **below `all` scope looking at their own record** (a manager must not see a hidden letter about themself).
- **Production:** `FILE_STORAGE_DIR` must be an **absolute, persistent, backed-up** path (a relative path under a container or release directory is lost on deploy).
- Known limitation: **no antivirus** scanning in Phase 2.

## 8. Lifecycle state machine

Case: `open -> completed | cancelled`. One open case per type per employee (`CASE_ALREADY_OPEN`); a closed case cannot be touched (`CASE_CLOSED`).

- **Onboarding:** checklist (contract signed, documents collected, bank details, equipment, orientation); completing needs every item done (`CHECKLIST_INCOMPLETE`).
- **Resignation / termination:** requires `last_working_day` (and optional notice date and reason); starting one sets the employee `on_notice`. Completing needs `last_working_day <= today` in the tenant timezone, otherwise `LAST_DAY_IN_FUTURE`. A resignation may complete as `resigned` or `retired`; a termination as `terminated`. Cancelling returns the employee to `active`.
- **On exit completion** (one transaction): employee status and `left_on` set, an `exit` history row written (its note is only what HR typed on completion; the case reason is never copied, and `exit`/`status` history notes are shown only to `hrm.lifecycle.read` holders), **still-pending invitations that carry the employee id lose it** (the invite stays valid but no longer links; the count goes in the `employee.exited` audit as `invitationsDetached`), **every department the employee headed loses its head**, **all other open cases of the person are cancelled** (audited with reason `employee_exited`), and `EmployeeExited` is published. Direct reports are **not** reassigned automatically.
- **Probation confirmation:** only for `employment_type = probation` (`NOT_ON_PROBATION`); `confirmed_on` between joined date and today; employment type becomes `permanent`.
- **P4:** exiting does **not** disable the person's login (HR may need the final payslip later). The exit screen warns and links to Users; the event carries `membershipId`. Revisit in Phase 6/7. To limit what the still-enabled login can do, `hrmContextEnricher` returns no `departmentIds`/`branchIds` for an employee whose status is resigned, terminated or retired: department/branch-scoped access ends at exit, while `own` scope on their own record keeps working. **`all`-scope grants are not touched**: an exited `hr_officer`/`payroll_manager` keeps reading every employee (sensitive fields included) until the login is disabled.

## 9. CSV import contract

Permissions `hrm.employee.import` **and** `hrm.employee.create` (preview, commit and template all need both). Two steps over the same text: `previewEmployeeImport` (parses, validates, reports; writes nothing) and `commitEmployeeImport` (re-validates, then writes **all-or-nothing in one transaction** [P6]).

- Limits: 1 MiB, 1000 data rows, UTF-8 (BOM allowed; a replacement character is rejected), comma delimiter, one header row, every row must have the header's column count.
- Header (case-insensitive, any order, columns may be omitted except the required ones):
  `employee_no, first_name, last_name, nic, dob, gender, marital_status, email, phone, address, department, designation, branch, manager_employee_no, employment_type, joined_on, probation_ends_on`.
  Required: `first_name`, `last_name`, `joined_on` (`YYYY-MM-DD`). Unknown, duplicate or `bank*` columns are rejected (bank details are not importable).
- `department` / `designation` / `branch` are matched by name (case-insensitive). `manager_employee_no` may point at an existing employee or an **earlier row** of the file.
- **Sensitive columns:** `nic` and `dob` need `hrm.employee.sensitive.read`; otherwise the row errors.
- **Create missing:** unknown departments/designations are auto-created only when the caller ticks "create missing" **and** holds `hrm.department.manage` / `hrm.designation.manage` respectively; otherwise they are row errors.
- **Duplicates** of `employee_no`, NIC or **email** are reported per row, against existing employees and earlier rows. Email uniqueness (case-insensitive) is enforced by import **and** by manual create/update (`EMPLOYEE_EMAIL_TAKEN`, under the employees lock).
- Manager chain depth is checked as in section 6 (20 levels, `MANAGER_DEPTH`); the plan limit is `ConflictError("PLAN_LIMIT")` on **commit**.
- Result: `{ rowCount, toCreate, newDepartments, newDesignations, errors[{row, field, message}] }`. Any error means nothing is created. The template (`GET /api/hrm/import-template`) is header plus one example row.
- Audit: one `employee.imported` row (count only) plus per-employee `employee.created`, `EmployeeJoined` per employee.
- **Export rule (for any future CSV/Excel export, not built in 2A):** sanitise every cell that starts with `=`, `+`, `-` or `@` (prefix with `'`) to prevent CSV/formula injection [risk S7].

## 10. Events, audit, error codes

Domain events (outbox, same transaction; **nothing consumes them yet**): `EmployeeJoined {employeeId, joinedOn}`, `EmployeeExited {employeeId, leftOn, status, membershipId|null}`.

Audit actions: `department.created/updated/deleted`, `designation.created/updated/deleted`, `employee.created/updated/imported/confirmed/exited`, `employee.emergency_contact_added/removed`, `employee.photo_changed`, `employee_document.uploaded/deleted`, `lifecycle.started/checklist_toggled/completed/cancelled`. Linking, unlinking and inviting a login are audited by core as `membership.employee_linked`, `membership.employee_unlinked` and `invitation.sent`; no `hrm.login_*` or `employee.login_*` rows exist.

`ConflictError` codes: `DEPARTMENT_NAME_TAKEN`, `DEPARTMENT_CYCLE`, `DEPARTMENT_NOT_EMPTY`, `DESIGNATION_TITLE_TAKEN`, `DESIGNATION_CYCLE`, `DESIGNATION_IN_USE`, `EMPLOYEE_NO_TAKEN`, `EMPLOYEE_EMAIL_TAKEN`, `NIC_TAKEN`, `MANAGER_CYCLE`, `MANAGER_DEPTH`, `PLAN_LIMIT`, `EMPLOYEE_EXITED`, `CASE_ALREADY_OPEN`, `CASE_CLOSED`, `CHECKLIST_INCOMPLETE`, `LAST_DAY_IN_FUTURE`, `NOT_ON_PROBATION`, `EMPLOYEE_ALREADY_LINKED`, `LOGIN_ALREADY_LINKED`, `LOGIN_NOT_ACTIVE`, `MEMBERSHIP_ALREADY_LINKED` (core), `SELF_LINK_CHANGE`. Validation failures are `ValidationError` with field errors (file errors use the `file` key).

## 11. Operations

- **Backfill for existing tenants:** `npm run db:backfill-roles -- --dry-run` previews, `npm run db:backfill-roles` applies (runs as the migrator role; refuses `NODE_ENV=production` without `--yes`). For each tenant it adds the `hrm.*` codes the templates give to the template roles (`owner`, `business_admin`, `hr_manager`, `hr_officer`, `department_manager`, `employee`, `payroll_manager`, `payroll_officer`) when the role does not hold that code at any scope. It is idempotent, never touches custom roles (`custom_*` keys) and never overwrites a tenant's own scope choice. Context caches expire within 60 s.
- **Environment:** `FILE_STORAGE_DIR`, `FILE_MAX_BYTES` (see `.env.example`).
- **Backups:** the database backup does **not** include uploaded files; back up `FILE_STORAGE_DIR` with it (risk S22).

## 12. Planning rulings and standing rulings

- **P1** HRM tables live in `src/modules/hrm/db/schema/*`; FKs to core tables are hand-written in a journaled migration.
- **P2** `core` never queries `hrm`; `departmentIds`/`branchIds` come from a registered context enricher inside the permission-bundle transaction, cached with it.
- **P3** One employee <-> at most one membership (partial unique index). Linking and inviting need `hrm.employee.update`, `core.user.manage` **and** `hrm.employee.sensitive.read` (a login linked to an employee reads that record's sensitive fields under `own` scope; invite also needs `core.user.invite`); unlinking needs the first two only; nobody can change the link on their **own** membership (`SELF_LINK_CHANGE`).
- **P4** Exit does not auto-disable the login; it drops only the login's department/branch scope (the enricher returns `{}` for exited employees). **ALL-scope grants (for example an exited `hr_officer` or `payroll_manager`) survive the exit until the login is disabled in Users**, and so does `own` scope on their own record. The exit panel says so; risk S27 records it and the owner decision (suspend at exit, or require a keep-login confirmation) is open.
- **P5** Rehire = new record; no reinstate; exited records are read-only except documents.
- **P6** Import is all-or-nothing and atomic; no bank details; create-missing is opt-in.
- **P7** Documents are PDF/image only (OOXML magic-byte validation is unreliable).
- **P8** No hard delete of employees; departments/designations deletable only when unused.
- Standing rulings made during execution: employees advisory lock before departments lock; manager chain depth 20 (`MANAGER_DEPTH`); import needs both `hrm.employee.import` and `hrm.employee.create`, plus `hrm.employee.sensitive.read` for NIC/DOB and `hrm.department.manage` / `hrm.designation.manage` for create-missing; exports sanitise `= + - @` cells; plan limit is a `ConflictError` on commit; email uniqueness is enforced on import and on manual create/update; hidden-from-employee documents at non-`all` scope for one's own record; exit clears department heads and cancels other open cases; `LAST_DAY_IN_FUTURE`; photo/document byte limits and serving headers as in section 7; storage dir must be absolute and persistent in production (enforced by env validation when `NODE_ENV=production`).

## 13. Known limitations

- No antivirus on uploads; local-disk storage is single-node and its durability/backup is the operator's job.
- Exited employees keep a working login, with all-scope grants intact, until an admin disables it (P4, risk S27).
- Employees created before email uniqueness was enforced may still share an email; only a changed email is re-checked.
- The enricher/permission cache is per process with a 60 s TTL: a department-head change reaches other instances after the TTL.
- Direct reports of an exiting manager are not reassigned automatically.
- Events are published but not consumed (Phase 2B).
- HR reports: filtering a report by a department outside the viewer's scope returns an empty report (not 404), like the employee list; CSV exports over 10 000 rows are refused with `REPORT_TOO_LARGE` (HTTP 400).
