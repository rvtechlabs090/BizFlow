# BizOS Phase 2A (Organisation and People) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A business can keep its people in BizOS: departments and designations, employee records with job history, photos and documents, lifecycle cases (onboarding, probation confirmation, resignation, termination), an optional link between an employee and a login, and CSV import, all scope-aware (a department manager sees only their department) and audited.

**Architecture:** A new `src/modules/hrm` module (service/repo/validation, own Drizzle schema under `hrm/db/schema`) on top of Phase 1 `core`. `core` gains three small, HR-agnostic pieces: a `files` table with a `FileStorage` interface (local disk), a *context enricher* registry (so `hrm` can supply `departmentIds`/`branchIds` to the request context without `core` importing `hrm`), and the employee-login link primitives. Everything tenant-owned has RLS, composite tenant FKs, and audit in the same transaction.

**Tech Stack:** Unchanged from Phase 1 (Next.js 16, Drizzle, PostgreSQL 16, Zod, Vitest, Playwright). One new dependency: `csv-parse` (Task 11). No other new services.

**Spec:** `docs/architecture/` (03 §5.3 HRM tables, 04 §3, 05 permissions and scopes, 06 module rules, 09 §Phase 2), plus the Phase 1 plan `docs/superpowers/plans/2026-12-24-phase-1-foundation.md` (conventions, rulings R1-R13) and `docs/modules/core.md` (what exists). This plan is **2A**; leave, holidays, HR reports and the PDPA inventory are **2B** and out of scope here.

## Global Constraints

All Phase 1 Global Constraints still bind (RLS expression and FORCE RLS, tenant id only from the session, UUIDv7 ids, `created_at/updated_at`, enums as `text`+CHECK, module boundaries, audit in the same transaction, permissions not role names). Additionally:

- Table list and columns for HRM come from [03 §5.3]; where this plan states a column, the plan wins. Composite FKs `(tenant_id, x_id)` to every tenant-owned parent; every parent exposes `UNIQUE (tenant_id, id)`.
- `hrm` imports only `core` (through `@/modules/core`); it never imports `attendance|payroll|crm|reports|platform`. Only `repo/` and `db/` touch Drizzle tables. [06 §2]
- Every `hrm` service starts with `assertModule(ctx, "hrm")` then `assertPermission(ctx, code)`; rows outside the caller's scope are **404 (`NotFoundError`)**, never 403. [05 §6]
- Permission codes (all `moduleCode: "hrm"`): `hrm.department.read`, `hrm.department.manage`, `hrm.designation.read`, `hrm.designation.manage`, `hrm.employee.read` (scoped), `hrm.employee.create`, `hrm.employee.update` (scoped), `hrm.employee.sensitive.read`, `hrm.employee.import`, `hrm.document.read` (scoped), `hrm.document.manage` (scoped), `hrm.lifecycle.read` (scoped), `hrm.lifecycle.manage` (scoped). Only the ones marked scoped have `supportsScope: true`.
- Sensitive employee fields = `nic`, `dob`, `bank_name`, `bank_branch`, `bank_account_no`. They are returned only to a caller holding `hrm.employee.sensitive.read`, or when reading **their own** record; otherwise the field is `null` and the detail carries `sensitiveHidden: true`. `bank_account_no` is encrypted at rest with `encryptField(plain, { aad: "<tenantId>:employee:<employeeId>" })` and never appears in lists, audit rows or logs (the audit redactor already masks `bankAccountNo` and `nic`).
- Dates of birth, joined/left/probation/confirmed dates are `date` columns handled as `YYYY-MM-DD` strings (no timezone conversion); "today" is computed in the tenant's timezone (default `Asia/Colombo`).
- Employee number: `EMP-0001` style, generated per tenant by an atomic counter; HR may supply their own (unique per tenant, 1-30 chars `[A-Za-z0-9._/-]`).
- Plan limit: creating (or importing) an employee fails with `ConflictError("PLAN_LIMIT")` when the count of employees with status `active|on_notice` would exceed `plans.max_employees` (null = unlimited).
- Files: PDF, PNG, JPEG, WebP only, validated by **magic bytes** (the declared MIME and file extension are ignored); documents max `FILE_MAX_BYTES` (default 5 242 880), photos max 2 097 152; stored on local disk under `FILE_STORAGE_DIR` (default `./storage`, git-ignored) with keys `<tenantId>/<yyyy>/<uuid>` (never the original name); served only through permission-checked route handlers with `Content-Disposition: attachment` (photos: `inline`), `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`. No antivirus in Phase 2 (documented limitation).
- Domain events (outbox, same transaction): `EmployeeJoined {employeeId, joinedOn}`, `EmployeeExited {employeeId, leftOn, status, membershipId|null}`. Nothing consumes them yet.
- UI follows the Phase 1 patterns (`getCtxOrRedirect`, `runAction`/`friendlyFailure`, `orForbidden`, `ActionForm`, `DataTable`, `ConfirmDialog`, `EmptyState`); English only; accessible tables with captions.

## Planning calls (rulings made while writing this plan; each costs little to reverse)

- **P1** HRM tables live in `src/modules/hrm/db/schema/*` and are added to `drizzle.config.ts`; because `hrm` may not import core's schema, FKs to core tables (`tenants`, `branches`, `files`, `memberships`, `invitations`) are written in a hand-written journaled migration, like RLS.
- **P2** `core` never queries `hrm` tables. `departmentIds`/`branchIds` in `RequestContext` come from a registered **context enricher** (`registerContextEnricher`), invoked inside the same tenant transaction that loads the permission bundle and cached with it. `department` scope = the departments the employee **heads**, those departments' descendants, and their own department; `branch` scope = their own branch.
- **P3** One employee <-> at most one membership (partial unique index). Linking needs **both** `hrm.employee.update` (on that employee) and `core.user.manage`; a user can never change the link on their **own** membership (`SELF_LINK_CHANGE`), which stops privilege escalation through `own` scope.
- **P4** Exiting an employee does **not** auto-disable their login (HR may need the final payslip later); the exit screen warns and links to Users. The event carries `membershipId`. *(Costs a manual step; revisit in Phase 6/7.)*
- **P5** Rehire creates a new employee record (new number); there is no "reinstate". Exited employees are read-only except documents.
- **P6** CSV import is **all-or-nothing and atomic**; bank details are not importable; missing departments/designations are auto-created only when the caller ticks "create missing".
- **P7** Documents are PDF/image only (no Office files) because magic-byte validation of OOXML zips is unreliable; photos are images only.
- **P8** Hard-deleting an employee is not offered (exit instead); departments/designations can be deleted only when unused.

## Review Focus

Failure modes the spec implies but no obvious task test would otherwise cover (each pinned by a test in the owning task):

1. **Department manager over-reach** → at `department` scope a manager lists/reads only employees of the departments they head (and descendants/own); a direct URL to another department's employee is 404; NIC/DOB/bank are hidden even inside their department; a login with no linked employee sees nothing at `own`/`department` scope. *(Tasks 5, 6)*
2. **Link escalation** → a member cannot link/unlink their own membership; one employee cannot be linked to two logins; linking needs both permissions; an employee id from another tenant is rejected. *(Task 2, 10)*
3. **Cycles in the org structure** → a department cannot become its own ancestor; a manager chain cannot loop (A manages B manages A, or self-manager). *(Tasks 4, 5)*
4. **Hostile uploads** → an `.exe` renamed `.pdf`, an oversize file, a zero-byte file, a path-traversal file name, and another tenant's file id are all rejected or 404; downloads carry `nosniff` + `attachment`. *(Tasks 1, 8)*
5. **Half-applied imports and numbering races** → a CSV with one bad row at the end creates **no** employees; duplicate `employee_no`/NIC/email inside the file or against existing rows are reported per row; 20 concurrent creates produce 20 distinct numbers. *(Tasks 5, 11)*

---

## File Structure (Phase 2A)

```
src/lib/env.ts                           + FILE_STORAGE_DIR, FILE_MAX_BYTES
src/modules/core/
  files/        storage.ts localDisk.ts validateUpload.ts fileService.ts repo/fileRepo.ts
  tenancy/      contextEnrichers.ts (new)  loadContext.ts contextCache.ts (extended)
  users/        service/employeeLink.ts (new)  service/invitations.ts (+employeeId)
  db/schema/    files.ts (new) tenancy.ts (+invitations.employee_id, memberships index)
  authz/        catalog.ts roleTemplates.ts (+hrm permissions/templates)
src/modules/hrm/
  index.ts                               public API
  db/schema/    index.ts org.ts people.ts lifecycle.ts counters.ts
  repo/         departmentRepo.ts designationRepo.ts employeeRepo.ts historyRepo.ts documentRepo.ts
                lifecycleRepo.ts importRepo.ts
  service/      departments.ts designations.ts employees.ts documents.ts lifecycle.ts
                loginLink.ts import.ts contextEnricher.ts
  validation/   orgSchemas.ts employeeSchemas.ts lifecycleSchemas.ts importSchema.ts
src/app/(app)/  departments/ designations/ employees/ (list, new, [id], import)
src/app/api/hrm/ employees/[id]/photo/route.ts  documents/[id]/route.ts  import-template/route.ts
src/app/_lib/bootstrap.ts                registers the hrm context enricher
drizzle/        0005_core_files.sql 0006_core_files_rls.sql 0007_hrm_schema.sql 0008_hrm_rls_fks.sql
scripts/        backfill-role-permissions.ts
tests/integration/ hrm-*.test.ts files.test.ts context-enrichers.test.ts employee-link.test.ts
tests/e2e/      hr-flow.spec.ts
docs/modules/hrm.md
```

---

### Task 1: Core files table and FileStorage

**Files:**
- Create: `src/modules/core/db/schema/files.ts`, `src/modules/core/files/{storage.ts,localDisk.ts,validateUpload.ts,fileService.ts}`, `src/modules/core/files/repo/fileRepo.ts`, `drizzle/0005_core_files.sql` (generated), `drizzle/0006_core_files_rls.sql` (custom)
- Modify: `src/modules/core/db/schema/index.ts`, `src/modules/core/db/rls.ts` (`rlsTables` += `files`), `src/lib/env.ts`, `.env.example`, `.gitignore` (`/storage`), `src/modules/core/index.ts`, `src/modules/core/db/schema/tenancy.ts` (`tenantProfiles.logoFileId` stays a plain uuid)
- Test: `src/modules/core/files/validateUpload.test.ts`, `src/modules/core/files/localDisk.test.ts`, `tests/integration/files.test.ts`

**Interfaces:**
- Consumes: `withTenant`, `recordAudit` is NOT used here (callers audit), `RequestContext`.
- Produces (exported from `@/modules/core`):
  - `interface FileStorage { put(key: string, data: Buffer): Promise<void>; get(key: string): Promise<Buffer>; delete(key: string): Promise<void> }`; `createLocalDiskStorage(rootDir: string): FileStorage` (rejects keys that resolve outside `rootDir`); `getFileStorage(): FileStorage` (rooted at `env.FILE_STORAGE_DIR`).
  - `type UploadKind = "photo" | "document"`; `validateUpload(input: { data: Buffer; kind: UploadKind; maxBytes?: number }): { mime: "application/pdf" | "image/png" | "image/jpeg" | "image/webp"; size: number; sha256: string }` throws `ValidationError({ file: [...] })`.
  - `type StoredFile = { id: string; originalName: string; mime: string; size: number; sha256: string; storageKey: string }`.
  - `withUploadedFile<T>(ctx: RequestContext, input: { data: Buffer; originalName: string; kind: UploadKind }, fn: (tx: Tx, file: StoredFile) => Promise<T>, db?: Db, storage?: FileStorage): Promise<T>` (validate, write bytes, run `withTenant` inserting the `files` row then `fn`; on any error delete the bytes).
  - `readStoredFile(tx: Tx, fileId: string, storage?: FileStorage): Promise<{ file: StoredFile; data: Buffer }>` (`NotFoundError` when the row is not visible under RLS).
  - `detachFile(tx: Tx, fileId: string): Promise<string>` (deletes the row, returns the storage key) and `discardStoredBytes(storageKey: string, storage?: FileStorage): Promise<void>` (callers run it after the transaction commits).
- `files` columns: `id, tenant_id, storage_key (unique), original_name, mime, size, sha256, uploaded_by, created_at, updated_at`; `UNIQUE (tenant_id, id)`; CHECK `size > 0`; `original_name` stored sanitised (basename only, control chars stripped, max 200).

- [ ] **Step 1: Write failing tests.** `validateUpload.test.ts`: accepts real tiny PDF/PNG/JPEG/WebP buffers and returns the sniffed mime, size and sha256; rejects an `MZ...` (exe) buffer, an empty buffer, a buffer over `maxBytes`, a photo kind given a PDF, and a PNG header with trailing garbage is accepted (header-only check). `localDisk.test.ts`: put/get/delete round-trip in a temp dir; key `../x` and absolute keys are rejected; get of a missing key throws. `files.test.ts` (integration): `withUploadedFile` stores row + bytes; tenant B cannot `readStoredFile` tenant A's id (`NotFoundError`); a throwing `fn` leaves no row and deletes the bytes; `originalName` `../../etc/passwd` is stored as `passwd`; `files` is in `rlsTables` and `findRlsProblems` stays empty; `detachFile` + `discardStoredBytes` removes both.
- [ ] **Step 2: Run to confirm failure.** `npx vitest run src/modules/core/files` and `npm run test:integration -- files` fail (modules missing).
- [ ] **Step 3: Implement.** Schema file with composite-FK-ready `unique("files_tenant_id_id_key")`; env: `FILE_STORAGE_DIR` (string, default `./storage`), `FILE_MAX_BYTES` (int, default 5242880, max 26214400); `.env.example` documents both. Generate `0005` with `npx drizzle-kit generate --name=core_files`; create `0006` with `--custom --name=core_files_rls` containing `enableTenantRls("files")` output and the same grant pattern used in `0003_core_grants.sql` for ordinary tenant tables (read it first).
- [ ] **Step 4: Verify.** `npm run lint && npm run typecheck && npm run depcheck && npm run test && npm run test:integration && npm run db:rls-check`.
- [ ] **Step 5: Commit** `feat(core): files table and local-disk FileStorage`.

---

### Task 2: Context enrichers and employee-login link primitives (core)

**Files:**
- Create: `src/modules/core/tenancy/contextEnrichers.ts`, `src/modules/core/users/service/employeeLink.ts`, `drizzle/0009_core_employee_link.sql` (generated; see numbering note below)
- Modify: `src/modules/core/tenancy/{loadContext.ts,contextCache.ts,context.ts}`, `src/modules/core/db/schema/tenancy.ts`, `src/modules/core/users/service/invitations.ts` (+ `repo`), `src/modules/core/index.ts`, `tests/integration/helpers/ctx.ts`
- Test: `tests/integration/context-enrichers.test.ts`, `tests/integration/employee-link.test.ts`

**Interfaces:**
- Produces (exported from core):
  - `type ContextEnrichment = { departmentIds?: readonly string[]; branchIds?: readonly string[] }`; `type ContextEnricher = { name: string; load(tx: Tx, input: { membershipId: string; employeeId?: string }): Promise<ContextEnrichment> }`; `registerContextEnricher(e: ContextEnricher): void` (idempotent by `name`: re-registering replaces); `clearContextEnrichers(): void` (tests only).
  - `ContextBundle` gains `departmentIds: readonly string[]` and `branchIds: readonly string[]`; `loadRequestContext(db, token, meta, opts?: { cache?: ContextCache; enrichers?: readonly ContextEnricher[] })` runs the enrichers **sequentially inside the same `withTenant` transaction** that loads grants, unions their arrays (deduplicated), caches them with the bundle and copies them into `RequestContext.departmentIds/branchIds`. An enricher that throws makes the context load fail (fail closed).
  - `setMembershipEmployee(ctx: RequestContext, membershipId: string, employeeId: string | null, db?: Db): Promise<void>`: needs `core.user.manage`; `ConflictError("SELF_LINK_CHANGE")` when `membershipId === ctx.membershipId`; `NotFoundError` when the membership is not in the tenant; unique violation -> `ConflictError("EMPLOYEE_ALREADY_LINKED")`; FK violation (employee not in this tenant) -> `NotFoundError`; audit `membership.employee_linked|employee_unlinked` (ids only); `invalidateMembershipCache(membershipId)`.
  - `inviteUser` input gains optional `employeeId?: string` stored in `invitations.employee_id`; `acceptInvitation` sets `memberships.employee_id` from it when that employee is still unlinked, otherwise accepts without linking and audits `invitation.link_skipped`.
- Schema (core, generated migration): `invitations.employee_id uuid null`; partial unique index `memberships_tenant_employee_uniq` on `(tenant_id, employee_id) WHERE employee_id IS NOT NULL`. (FKs to `employees` come in Task 3.)
- Numbering note: Tasks 1 and 2 both add core migrations; if `0005`/`0006` are taken by Task 1, generate Task 2's as the next free number and renumber the HRM ones in Task 3 accordingly. The journal order, not the numbers quoted in this plan, is binding.

- [ ] **Step 1: Write failing tests.** `context-enrichers.test.ts`: with a fake enricher returning `{departmentIds:["d1"], branchIds:["b1"]}` the loaded ctx carries them; two enrichers are unioned; the values are cached (enricher runs once across two loads inside the TTL, again after `invalidateMembershipCache`); an enricher that throws rejects `loadRequestContext`; re-registering the same name replaces. `employee-link.test.ts`: link/unlink happy path updates `ctx.employeeId` after cache invalidation; self change rejected; missing `core.user.manage` -> `PERMISSION_DENIED`; membership of another tenant -> `NotFoundError`; second membership linking the same employee -> `EMPLOYEE_ALREADY_LINKED` (use a raw employee id inserted with the migrator handle; no FK exists until Task 3, so mark the "foreign tenant employee" case `it.todo` here and cover it in Task 10); invitation carrying `employeeId` links on accept; accept with the employee already linked still succeeds and audits `invitation.link_skipped`.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** per the interfaces. `scopeFilterFor` already reads `ctx.departmentIds/branchIds`; do not change it. Update the `ctxFor` test helper to accept optional enrichers.
- [ ] **Step 4: Verify** full gate set (`lint, typecheck, depcheck, test, test:integration, db:rls-check`).
- [ ] **Step 5: Commit** `feat(core): context enrichers and employee login link`.

---

### Task 3: HRM schema, permissions, role templates, migrations

**Files:**
- Create: `src/modules/hrm/index.ts` (empty public API for now), `src/modules/hrm/db/schema/{index.ts,org.ts,people.ts,lifecycle.ts,counters.ts}`, `drizzle/0007_hrm_schema.sql` (generated), `drizzle/0008_hrm_rls_fks.sql` (custom)
- Modify: `drizzle.config.ts` (schema array adds `./src/modules/hrm/db/schema/index.ts`), `src/modules/core/authz/catalog.ts` (append the HRM permission defs as data; core stays free of hrm imports), `src/modules/core/authz/roleTemplates.ts`, `src/modules/core/db/rls.ts` (`rlsTables`), `src/modules/core/tenancy/navigation.ts`, `.dependency-cruiser.cjs` (rule `hrm-imports-only-core`), `tests/integration/permission-matrix.test.ts`
- Test: `tests/integration/hrm-schema.test.ts`, `tests/integration/rls-coverage.test.ts` (extend), `tests/integration/permission-matrix.test.ts` (update golden), `tests/integration/tenant-isolation.test.ts` (extend the harness with employees, departments and employee_documents rows: tenant B sees none of tenant A's, and the pooled-connection no-context read returns zero rows)

**Interfaces:**
- Tables (all with `id`, `tenant_id`, `created_at`, `updated_at` unless noted; every one gets RLS; `UNIQUE (tenant_id, id)` on parents):
  - `departments`: `name`, `code null`, `parent_id null`, `head_employee_id null`, `branch_id null`; `UNIQUE (tenant_id, lower(name))`; composite FKs to departments (parent), employees (head), branches.
  - `designations`: `title`, `level int null`, `reports_to_designation_id null`; `UNIQUE (tenant_id, lower(title))`.
  - `employees`: columns from [03 §5.3] with `status` CHECK (`active,on_notice,resigned,terminated,retired`), `employment_type` CHECK (`permanent,contract,probation,intern,casual`), `gender` CHECK (`male,female,other`) null, `marital_status` CHECK (`single,married,divorced,widowed`) null; `bank_account_no` stores the ciphertext; `UNIQUE (tenant_id, employee_no)`; partial unique `(tenant_id, lower(nic)) WHERE nic IS NOT NULL`; CHECK `left_on IS NULL OR left_on >= joined_on`; CHECK `manager_employee_id <> id`; composite FKs to departments, designations, branches, employees (manager), files (`photo_file_id`).
  - `employee_emergency_contacts` (`employee_id`, `name`, `relationship`, `phone`), `employment_history` (`employee_id`, `effective_on date`, `change_type` CHECK `join,promotion,transfer,status,confirmation,exit`, `from jsonb`, `to jsonb`, `note`, `created_by`), `employee_documents` (`employee_id`, `type` CHECK `nic_copy,contract,certificate,cv,other`, `file_id`, `title`, `visible_to_employee bool default false`), `lifecycle_cases` (`employee_id`, `type` CHECK `onboarding,resignation,termination`, `status` CHECK `open,completed,cancelled`, `notice_date null`, `last_working_day null`, `reason null`, `checklist jsonb`, `completed_at null`, `exit_status null`), `hrm_counters` (`tenant_id`, `key`, `value bigint`, PK `(tenant_id, key)`).
  - `0008` also adds: composite FKs from these tables to core tables (`tenants(id)`, `branches (tenant_id,id)`, `files (tenant_id,id)`), `memberships (tenant_id, employee_id) -> employees (tenant_id,id)`, `invitations (tenant_id, employee_id) -> employees (tenant_id,id)`, RLS for every new tenant table, and grants following the pattern of `0003`; only `repo/` code will write.
- `hrmPermissions` defs appended to `allPermissions` (codes in Global Constraints). Role templates (all other roles keep today's grants):
  - `owner`, `business_admin`: everything (derived, no change).
  - `hr_manager`: every `hrm.*` at `all`.
  - `hr_officer`: `hrm.employee.read|create|update`, `hrm.employee.sensitive.read`, `hrm.document.read|manage`, `hrm.lifecycle.read|manage`, `hrm.department.read`, `hrm.designation.read`, all at `all`.
  - `department_manager`: `hrm.employee.read` at `department`, `hrm.department.read`, `hrm.designation.read`.
  - `employee`: `hrm.employee.read` at `own`, `hrm.document.read` at `own`, `hrm.department.read`, `hrm.designation.read`.
  - `payroll_manager`: `hrm.employee.read` at `all` + `hrm.employee.sensitive.read`; `payroll_officer`: `hrm.employee.read` at `all`.
- Navigation: items `employees` (`/employees`, icon `Users`, anyOf `hrm.employee.read`), `departments` (`/departments`, `Network`, `hrm.department.read`), `designations` (`/designations`, `BadgeCheck`, `hrm.designation.read`), all with `module: "hrm"`.

- [ ] **Step 1: Write failing tests.** `hrm-schema.test.ts` (migrator handle, same style as `schema-constraints.test.ts`): duplicate `employee_no` per tenant rejected, same number in another tenant allowed; duplicate NIC (case-insensitive) rejected; self-manager rejected; `left_on < joined_on` rejected; a composite FK rejects an employee pointing at a department of **another tenant**; `memberships.employee_id` pointing at another tenant's employee rejected; invalid enum values rejected. `rls-coverage.test.ts`: all new tables appear in `rlsTables` and `findRlsProblems` is empty. `permission-matrix.test.ts`: update the golden to the new catalog/templates **deliberately** (diff reviewed in the commit).
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** schemas (no `.references()` to core tables; composite `foreignKey` between hrm tables via lazy arrow refs to avoid circular-import problems), generate `0007` with `npx drizzle-kit generate --name=hrm_schema`, hand-write `0008` (custom), update `rlsTables`, catalog, templates, navigation, depcheck rule: `from ^src/modules/hrm/ -> to ^src/modules/(attendance|payroll|crm|reports|platform)/` forbidden.
- [ ] **Step 4: Verify** full gate set; run `npm run seed` against a throwaway DB to confirm the new permissions seed (tests already do this through `seedCatalogs`).
- [ ] **Step 5: Commit** `feat(hrm): schema, permissions, role templates and navigation`.

---

### Task 4: Departments and designations (service + UI)

**Files:**
- Create: `src/modules/hrm/repo/{departmentRepo.ts,designationRepo.ts}`, `src/modules/hrm/service/{departments.ts,designations.ts}`, `src/modules/hrm/validation/orgSchemas.ts`, `src/app/(app)/departments/{page.tsx,actions.ts,DepartmentDialogs.tsx}`, `src/app/(app)/designations/{page.tsx,actions.ts,DesignationDialogs.tsx}`
- Modify: `src/modules/hrm/index.ts`, `src/app/_lib/errorMessages.ts` (+ friendly messages for the new codes)
- Test: `tests/integration/hrm-org.test.ts`, `src/modules/hrm/validation/orgSchemas.test.ts`

**Interfaces:**
- Produces (exported from `@/modules/hrm`):
  - `type Department = { id; name; code: string|null; parentId: string|null; headEmployeeId: string|null; headName: string|null; branchId: string|null; employeeCount: number; createdAt; updatedAt }`; `type Designation = { id; title; level: number|null; reportsToDesignationId: string|null; employeeCount: number; createdAt; updatedAt }`.
  - `listDepartments(ctx, db?): Promise<Department[]>` (needs `hrm.department.read`, ordered by name); `createDepartment(ctx, input: unknown, db?)`, `updateDepartment(ctx, id, input, db?)`, `deleteDepartment(ctx, id, db?)` (need `hrm.department.manage`).
  - Same shape for designations: `listDesignations`, `createDesignation`, `updateDesignation`, `deleteDesignation`.
- Rules: names unique per tenant case-insensitively (`ConflictError("DEPARTMENT_NAME_TAKEN"|"DESIGNATION_TITLE_TAKEN")`); `parentId` must exist in tenant and must not create a cycle (`ConflictError("DEPARTMENT_CYCLE")`, checked with a recursive CTE inside the tenant transaction after taking an advisory lock `lockTenantScope`-style per tenant+"departments"); `headEmployeeId` must be an `active|on_notice` employee of the tenant (else `ValidationError`); delete blocked with `ConflictError("DEPARTMENT_NOT_EMPTY")` when the department has employees or children, `ConflictError("DESIGNATION_IN_USE")` when employees use it; any change to parent/head/branch calls `invalidateTenantCache(ctx.tenantId)`. Audit: `department.created|updated|deleted`, `designation.created|updated|deleted` with before/after.

- [ ] **Step 1: Write failing tests** (`hrm-org.test.ts`): CRUD happy paths with audit rows; permission matrix (read-only role cannot create; no `hrm` module -> `MODULE_DISABLED`); duplicate name case-insensitive; cross-tenant parent/head/branch id -> `NotFoundError`/`ValidationError`; **cycle**: A->B->C then setting A's parent to C fails, setting a department as its own parent fails, two concurrent updates that would together form a cycle leave the tree acyclic; delete blocked when children/employees exist (insert employees with the migrator handle); plan has no limit on departments. Validation unit test: trims, length limits (name 2-100, code 1-20 `[A-Z0-9_-]`), unknown keys rejected (`z.strictObject`).
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** services and repos following `core/settings/service/branchService.ts` (assert permission, `parseOrThrow`, `withTenant`, audit in the same tx); pages follow `settings/branches` (table with caption, dialogs for create/edit, `ConfirmDialog` for delete, `EmptyState`); pickers for parent/head/branch load their options server-side.
- [ ] **Step 4: Verify** full gate set.
- [ ] **Step 5: Commit** `feat(hrm): departments and designations`.

---

### Task 5: Employee service (create, read, list, update, history)

**Files:**
- Create: `src/modules/hrm/repo/{employeeRepo.ts,historyRepo.ts}`, `src/modules/hrm/service/employees.ts`, `src/modules/hrm/validation/employeeSchemas.ts`
- Modify: `src/modules/hrm/index.ts`, `src/modules/hrm/db/schema` only if a missing index surfaces
- Test: `tests/integration/hrm-employees.test.ts`, `src/modules/hrm/validation/employeeSchemas.test.ts`

**Interfaces:**
- Produces (exported from `@/modules/hrm`):
  - `type EmployeeSummary = { id; employeeNo; fullName; email|null; phone|null; departmentId|null; departmentName|null; designationId|null; designationTitle|null; branchId|null; employmentType; status; joinedOn: string; photoFileId|null }` (never contains sensitive fields).
  - `type EmployeeDetail = EmployeeSummary & { firstName; lastName; address|null; managerEmployeeId|null; managerName|null; probationEndsOn|null; confirmedOn|null; leftOn|null; gender|null; maritalStatus|null; nic|null; dob|null; bankName|null; bankBranch|null; bankAccountNo|null; sensitiveHidden: boolean; emergencyContacts: EmergencyContact[]; linkedMembershipId|null }`.
  - `listEmployees(ctx, query: { search?: string; departmentId?: string; designationId?: string; branchId?: string; status?: string; page?: number; pageSize?: number }, db?): Promise<{ rows: EmployeeSummary[]; total: number }>`: needs `hrm.employee.read`; filtered by `scopeFilterFor(ctx, "hrm.employee.read", { employeeId: employees.id, departmentId: employees.departmentId, branchId: employees.branchId })`; `search` matches employee number, full name, email, phone (ILIKE, escaped), page size capped at 100, default 25, stable order `employee_no`.
  - `getEmployee(ctx, id, db?): Promise<EmployeeDetail>` (same scope filter; out of scope or other tenant -> `NotFoundError`).
  - `createEmployee(ctx, input: unknown, db?): Promise<EmployeeDetail>`; `updateEmployee(ctx, id, input: unknown, opts?: { effectiveOn?: string }, db?): Promise<EmployeeDetail>`; `addEmergencyContact(ctx, employeeId, input, db?)`, `removeEmergencyContact(ctx, employeeId, contactId, db?)`; `listEmploymentHistory(ctx, employeeId, db?): Promise<HistoryEntry[]>` (newest first; needs `hrm.employee.read` in scope).
  - Internal helper reused by Tasks 9 and 11: `nextEmployeeNumber(tx, tenantId): Promise<string>` using `INSERT INTO hrm_counters ... ON CONFLICT (tenant_id,key) DO UPDATE SET value = hrm_counters.value + 1 RETURNING value` formatted `EMP-` + 4-digit zero pad.
- Rules: create needs `hrm.employee.create`; update needs `hrm.employee.update` **and** the row in that permission's scope; setting sensitive fields on create/update additionally needs `hrm.employee.sensitive.read` (else those inputs are rejected with `ValidationError`, never silently dropped); `status`, `leftOn`, `confirmedOn` are **not** updatable here (lifecycle service owns them; unknown keys rejected); exited employees (`resigned|terminated|retired`) reject updates with `ConflictError("EMPLOYEE_EXITED")`; manager must be an `active|on_notice` employee of the tenant and the chain must stay acyclic and at most 20 deep (`ConflictError("MANAGER_CYCLE")`, recursive CTE under the same advisory lock); department/designation/branch ids validated in-tenant; NIC accepted as old (`^\d{9}[vVxX]$`) or new (`^\d{12}$`) format, normalised to upper case; email normalised with core `normalizeEmail`; `bank_account_no` encrypted with the AAD above; plan limit enforced (see Global Constraints) under a per-tenant advisory lock; history rows written in the same tx: `join` at creation (to = tracked fields), and on update `promotion` (designation), `transfer` (department, branch, manager), `status` (employment type) with `from`/`to` jsonb of ids only, `effective_on` = `opts.effectiveOn` (must be between `joined_on` and today) or today; `EmployeeJoined` outbox event on create; audit `employee.created|updated` (before/after of non-sensitive fields; the redactor masks the rest). A department/branch/manager change calls `invalidateTenantCache(ctx.tenantId)`.

- [ ] **Step 1: Write failing tests** (`hrm-employees.test.ts`, using a small fixture helper `tests/integration/helpers/hrmFixtures.ts` with `mkDepartment`, `mkEmployee`, `ctxWithHrm(t, tenantId, grants)` where grants carry scopes): create with generated number; custom number accepted and duplicate rejected (`EMPLOYEE_NO_TAKEN`); **20 concurrent creates give 20 distinct numbers**; plan limit (Starter max 25: the 26th active fails, an exited one does not count); scope matrix: `all` lists everything, `department` lists only employees in the departments headed + descendants + own, `own` lists only self, a context with no employee linked lists nothing, out-of-scope `getEmployee` is `NotFoundError` and cross-tenant is `NotFoundError`; sensitive fields hidden without `hrm.employee.sensitive.read` (null + `sensitiveHidden`), visible with it, visible on one's **own** record; bank account is ciphertext in the DB (`select bank_account_no` via migrator handle is not the plain value) and absent from audit rows; update writes the right history rows (promotion/transfer/status) and an `effectiveOn` before `joined_on` or in the future is rejected; manager cycle (A->B->A, self, depth 21) rejected; updating an exited employee rejected; `status` in the update input rejected as unknown; search escapes `%`/`_`; page size capped. `employeeSchemas.test.ts`: NIC formats, name length, email, phone, date formats, unknown keys.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** (repo functions take `tx: Tx` and are the only Drizzle users; services orchestrate). Build the scope predicate once in the service and pass it to the repo.
- [ ] **Step 4: Verify** full gate set.
- [ ] **Step 5: Commit** `feat(hrm): employee service with history and scope-aware reads`.

---

### Task 6: HRM context enricher and scope tests

**Files:**
- Create: `src/modules/hrm/service/contextEnricher.ts`, `src/app/_lib/bootstrap.ts`
- Modify: `src/modules/hrm/index.ts` (export `hrmContextEnricher`), `src/app/_lib/getCtxOrRedirect.ts` (side-effect import of `./bootstrap`), `tests/integration/helpers/ctx.ts` (register the hrm enricher by default via `registerContextEnricher`)
- Test: `tests/integration/hrm-scope.test.ts`

**Interfaces:**
- Produces: `hrmContextEnricher: ContextEnricher` (`name: "hrm"`). For a membership with `employeeId`, returns `departmentIds` = (own department) ∪ (departments where `head_employee_id = employeeId`) ∪ (all descendants of those, recursive CTE) and `branchIds` = `[employee.branch_id]` when set; no employee -> `{}`. `bootstrap.ts` calls `registerContextEnricher(hrmContextEnricher)` at import time (idempotent).
- Department/head/parent/branch/employee-department changes already call `invalidateTenantCache` (Task 4/5), so enrichments refresh immediately.

- [ ] **Step 1: Write failing tests** (`hrm-scope.test.ts`, end to end through `loadRequestContext`): a manager who heads "Sales" (with child "Sales-North") and belongs to "Ops" sees employees of Sales, Sales-North and Ops only; moving the head to someone else changes the manager's list on the next request (cache invalidated); a branch-scope user sees only their branch; a member with a role holding `hrm.employee.read` at `department` but **no linked employee** sees nothing; a terminated head still resolves departments but `getEmployee` of out-of-scope ids stays 404; tenant B's departments never leak into tenant A's context even with identical names. The `department_manager` template test: seeding a tenant and assigning that role to a headed employee yields the expected list.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify** full gate set.
- [ ] **Step 5: Commit** `feat(hrm): department and branch scope from employee context`.

---

### Task 7: Employee UI (list, create, detail, edit)

**Files:**
- Create: `src/app/(app)/employees/{page.tsx,new/page.tsx,[id]/page.tsx,[id]/edit/page.tsx,actions.ts,_components/{EmployeeForm.tsx,EmployeeFilters.tsx,HistoryList.tsx,EmergencyContacts.tsx}}`
- Modify: `src/components/layout/nav-icons.tsx` (icons `Users`, `Network`, `BadgeCheck` if missing), `src/app/_lib/errorMessages.ts`
- Test: `src/app/(app)/employees/_components/*.test.ts` (pure helpers only), extend `src/app/_lib/errorMessages.test.ts`

**Interfaces:**
- Consumes: Task 4/5 services. Produces actions `createEmployeeAction`, `updateEmployeeAction`, `addEmergencyContactAction`, `removeEmergencyContactAction` (all `getCtxOrRedirect()` first, then `runAction` + `friendlyFailure`, `revalidatePath`).
- Pages: `/employees` (search box + filters department/designation/status/branch via query string; server-driven pagination; columns number, name, department, designation, status badge, joined; empty state with "Add employee" and "Import" when permitted); `/employees/new`; `/employees/[id]` (summary header with photo, tabs implemented as sections: Overview, Job and history, Emergency contacts; sensitive block shows "Hidden" when `sensitiveHidden`); `/employees/[id]/edit`. Pages call `orForbidden`; a `NotFoundError` renders Next `notFound()`.
- UI rules: bank account shown masked (`****1234`) with the full value only on the edit form for holders of the permission; dates shown with `formatDate`; forms preserve input on error (`FormState.values`).

- [ ] **Step 1: Write failing tests** for the pure helpers (mask function `maskAccount`, query-string parsing `parseEmployeeQuery` with bounds/defaults, `friendlyFailure` mappings for `EMPLOYEE_NO_TAKEN`, `PLAN_LIMIT`, `MANAGER_CYCLE`, `EMPLOYEE_EXITED`).
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** the pages and actions.
- [ ] **Step 4: Verify** `npm run lint && npm run typecheck && npm run depcheck && npm run test && npm run build`; start the dev server on a free port with a throwaway DB (see README) and click through list -> create -> detail -> edit once, recording the observation in the report (e2e comes in Task 12).
- [ ] **Step 5: Commit** `feat(app): employee list, create, detail and edit`.

---

### Task 8: Photos and documents

**Files:**
- Create: `src/modules/hrm/repo/documentRepo.ts`, `src/modules/hrm/service/documents.ts`, `src/app/api/hrm/employees/[id]/photo/route.ts`, `src/app/api/hrm/documents/[id]/route.ts`, `src/app/(app)/employees/[id]/_components/{PhotoUpload.tsx,Documents.tsx}`
- Modify: `src/modules/hrm/index.ts`, `src/app/(app)/employees/[id]/page.tsx`, `src/app/(app)/employees/actions.ts`, `next.config.ts` (`experimental.serverActions.bodySizeLimit: "6mb"`)
- Test: `tests/integration/hrm-documents.test.ts`

**Interfaces:**
- Consumes: Task 1 (`withUploadedFile`, `readStoredFile`, `detachFile`, `discardStoredBytes`).
- Produces: `setEmployeePhoto(ctx, employeeId, upload: { data: Buffer; originalName: string }, db?): Promise<void>` (needs `hrm.employee.update` in scope; replaces the previous photo and discards its bytes after commit); `removeEmployeePhoto(ctx, employeeId, db?)`; `uploadDocument(ctx, employeeId, input: { type: string; title: string; visibleToEmployee: boolean }, upload, db?): Promise<EmployeeDocument>`; `listDocuments(ctx, employeeId, db?)`; `deleteDocument(ctx, documentId, db?)`; `openDocument(ctx, documentId, db?): Promise<{ data: Buffer; mime: string; fileName: string }>`; `openEmployeePhoto(ctx, employeeId, db?)`.
- Permissions: photo view follows `hrm.employee.read` scope; documents: `hrm.document.manage` (scoped) to upload/delete, `hrm.document.read` (scoped) to list/open; at `own` scope (the employee themself) only documents with `visible_to_employee = true` are listed/opened (others `NotFoundError`). Audit `employee.photo_changed`, `employee_document.uploaded|deleted` (type, title, file id, size; never content). Routes return 404 for anything unreadable, set headers per Global Constraints, and use `getCtxOrRedirect`-equivalent session loading (return 401 JSON for no session).

- [ ] **Step 1: Write failing tests** (`hrm-documents.test.ts`): upload/list/open/delete happy path with audit; an `.exe` renamed `.pdf` rejected, a 0-byte and an oversize file rejected, `../../x.pdf` stored as `x.pdf`; photo kind accepts only images and enforces 2 MB; another tenant's document id -> `NotFoundError`; out-of-scope employee's document -> `NotFoundError`; at `own` scope only visible-to-employee documents are listed and openable; replacing a photo deletes the old bytes after commit and a failed replace keeps the old one; deleting a document removes the row and bytes; route handler unit/integration check: response headers include `X-Content-Type-Options: nosniff`, `Content-Disposition: attachment; filename=...` (photo `inline`), `Cache-Control: private, no-store`, and no-session returns 401.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify** full gate set including `npm run build`.
- [ ] **Step 5: Commit** `feat(hrm): employee photos and documents`.

---

### Task 9: Lifecycle cases (onboarding, probation, resignation, termination, exit)

**Files:**
- Create: `src/modules/hrm/repo/lifecycleRepo.ts`, `src/modules/hrm/service/lifecycle.ts`, `src/modules/hrm/validation/lifecycleSchemas.ts`, `src/app/(app)/employees/[id]/_components/Lifecycle.tsx`
- Modify: `src/modules/hrm/index.ts`, `src/app/(app)/employees/[id]/page.tsx`, `src/app/(app)/employees/actions.ts`
- Test: `tests/integration/hrm-lifecycle.test.ts`, `src/modules/hrm/validation/lifecycleSchemas.test.ts`

**Interfaces:**
- Produces: `startLifecycleCase(ctx, employeeId, input: { type: "onboarding"|"resignation"|"termination"; noticeDate?: string; lastWorkingDay?: string; reason?: string }, db?): Promise<LifecycleCase>`; `toggleChecklistItem(ctx, caseId, itemKey: string, done: boolean, db?)`; `completeLifecycleCase(ctx, caseId, input: { exitStatus?: "resigned"|"retired"; note?: string }, db?): Promise<void>`; `cancelLifecycleCase(ctx, caseId, db?)`; `confirmProbation(ctx, employeeId, input: { confirmedOn: string }, db?)`; `listLifecycleCases(ctx, employeeId, db?)`.
- Checklist templates (constants in `lifecycleSchemas.ts`, copied into `checklist` as `{ key, label, done, doneAt|null, doneBy|null }[]` at start): onboarding = `contract_signed, documents_collected, bank_details, equipment, orientation`; resignation = `letter_received, handover, equipment_returned, final_settlement_reviewed`; termination = `notice_served, equipment_returned, final_settlement_reviewed`.
- Rules: needs `hrm.lifecycle.manage` (read: `hrm.lifecycle.read`), scoped; at most one open case per `(employee, type)` (`ConflictError("CASE_ALREADY_OPEN")`); starting resignation/termination requires `lastWorkingDay >= joined_on` and sets employee status `on_notice`; cancelling restores `active`; completing resignation sets status `resigned|retired` (per `exitStatus`, default `resigned`), completing termination sets `terminated`, both set `left_on = last_working_day`, write history `exit`, publish `EmployeeExited`, audit `employee.exited`, and call `invalidateTenantCache`; completing onboarding requires every item done; an exited employee cannot start new cases (`EMPLOYEE_EXITED`); `confirmProbation` requires `employment_type = probation`, sets `employment_type = permanent`, `confirmed_on`, history `confirmation`, audit `employee.confirmed`; `confirmedOn` between `joined_on` and today. Per P4 nothing disables the login; the UI exit panel shows a notice with a link to `/settings/users` when the employee has a linked membership.

- [ ] **Step 1: Write failing tests:** full resignation path (start -> on_notice -> complete -> `resigned`, `left_on`, history `exit`, outbox `EmployeeExited` with `membershipId`), cancellation restores `active`, termination path, retirement via `exitStatus`, duplicate open case rejected, completing onboarding with an undone item rejected, probation confirmation happy path and wrong-type rejection, scope (department manager with only `hrm.lifecycle.read` cannot start; out-of-scope employee -> 404), checklist toggle audited, exited employee cannot start a case; headcount for plan limit drops after exit (create succeeds again at the limit).
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify** full gate set.
- [ ] **Step 5: Commit** `feat(hrm): lifecycle cases and probation confirmation`.

---

### Task 10: Employee login link and invite (hrm service + UI)

**Files:**
- Create: `src/modules/hrm/service/loginLink.ts`, `src/app/(app)/employees/[id]/_components/LoginAccess.tsx`
- Modify: `src/modules/hrm/index.ts`, `src/app/(app)/employees/[id]/page.tsx`, `src/app/(app)/employees/actions.ts`, `tests/integration/employee-link.test.ts` (enable the cross-tenant case left as `it.todo` in Task 2)
- Test: `tests/integration/hrm-login-link.test.ts`

**Interfaces:**
- Consumes: core `setMembershipEmployee`, `inviteUser` (with `employeeId`), `listMembers`.
- Produces: `linkEmployeeLogin(ctx, employeeId, membershipId, db?)`, `unlinkEmployeeLogin(ctx, employeeId, db?)`, `inviteEmployeeLogin(ctx, employeeId, input: { email: string; roleIds: string[] }, db?)`, `getEmployeeLoginState(ctx, employeeId, db?): Promise<{ linked: { membershipId: string; email: string; status: string } | null; linkable: { membershipId: string; email: string; name: string }[] }>` (linkable only computed for holders of `core.user.read`).
- Rules: each function asserts `hrm.employee.update` on that employee (scoped, 404 otherwise) **and** relies on core's `core.user.manage`/`core.user.invite` checks; exited employees cannot be linked or invited; audit comes from core plus `employee.login_linked|login_unlinked|login_invited` in hrm.

- [ ] **Step 1: Write failing tests:** link then `ctx.employeeId` resolves after reload; own-membership link/unlink -> `SELF_LINK_CHANGE`; a user holding only `hrm.employee.update` (no `core.user.manage`) is denied; a user holding only `core.user.manage` for an employee out of their scope gets `NotFoundError`; second login to the same employee -> `EMPLOYEE_ALREADY_LINKED`; an employee id from **another tenant** -> `NotFoundError`; invite with `employeeId` then accept links; exited employee rejected; after link, `own`-scope reads return the employee's own record with sensitive fields visible.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** service and the "Login access" panel (shows linked email, unlink with `ConfirmDialog`, link picker, invite form reusing the role picker data from core `listRoles`).
- [ ] **Step 4: Verify** full gate set.
- [ ] **Step 5: Commit** `feat(hrm): link employees to logins and invite them`.

---

### Task 11: CSV employee import

**Files:**
- Create: `src/modules/hrm/repo/importRepo.ts`, `src/modules/hrm/service/import.ts`, `src/modules/hrm/validation/importSchema.ts`, `src/app/(app)/employees/import/{page.tsx,actions.ts,ImportForm.tsx}`, `src/app/api/hrm/import-template/route.ts`
- Modify: `package.json` / lockfile (`csv-parse`), `src/modules/hrm/index.ts`, `src/app/(app)/employees/page.tsx` (Import button when permitted)
- Test: `tests/integration/hrm-import.test.ts`, `src/modules/hrm/validation/importSchema.test.ts`

**Interfaces:**
- Produces: `previewEmployeeImport(ctx, csvText: string, opts: { createMissing: boolean }, db?): Promise<ImportPreview>` and `commitEmployeeImport(ctx, csvText: string, opts: { createMissing: boolean }, db?): Promise<{ created: number }>`, where `ImportPreview = { rowCount: number; toCreate: number; newDepartments: string[]; newDesignations: string[]; errors: { row: number; field: string; message: string }[] }`. Both need `hrm.employee.import`; commit throws `ValidationError` when preview would have errors.
- CSV contract (header row required, case-insensitive, UTF-8 with optional BOM, `,` delimiter, CRLF/LF, RFC 4180 quotes): `employee_no, first_name, last_name, nic, dob, gender, marital_status, email, phone, address, department, designation, branch, manager_employee_no, employment_type, joined_on, probation_ends_on`. Required: `first_name, last_name, joined_on`. Unknown columns and bank columns -> error naming the column. Max 1 MiB and 1 000 data rows (`ValidationError` otherwise). Department/designation/branch/manager referenced by **name/number** (case-insensitive); unknown -> row error unless `createMissing` (departments/designations only; branches and managers must exist; managers may reference an `employee_no` earlier in the same file). Duplicate `employee_no`/NIC/email within the file or against existing employees -> row error. Dates `YYYY-MM-DD`. `employment_type` defaults `permanent`. Commit runs in **one transaction**, takes the employee advisory lock, enforces the plan limit for the whole batch, assigns numbers for blank `employee_no`, writes `join` history, `EmployeeJoined` events and one audit row per employee (`employee.created`, `via: "import"`) plus an `employee.imported` summary row. Cells beginning with `=`, `+`, `-`, `@` are stored as given (no mutation) but flagged in the preview as a warning-free pass; exports (2B) must sanitise them (noted in `docs/modules/hrm.md`).

- [ ] **Step 1: Write failing tests:** happy path of 5 rows incl. quoted commas, BOM and CRLF; **a bad row at the end creates zero employees**; duplicate number/NIC/email inside the file and versus existing rows each reported with the right row number; unknown department fails without `createMissing` and creates departments/designations with it; manager reference within the file; plan-limit overflow rejects the whole file; >1 000 rows and >1 MiB rejected; bank column rejected; permission denied without `hrm.employee.import`; preview is read-only (no rows, no audit); commit audit has one row per employee plus the summary; two concurrent commits of the same file result in one success and one duplicate-error outcome (no duplicates created).
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** with `csv-parse/sync` (`bom: true`, `relax_column_count: false`, `skip_empty_lines: true`); the page uses two server actions (`previewImportAction`, `commitImportAction`) receiving the same uploaded file; the template route returns a CSV with the header and one example row (`Content-Disposition: attachment`, permission-checked).
- [ ] **Step 4: Verify** full gate set including `npm run build`.
- [ ] **Step 5: Commit** `feat(hrm): CSV employee import`.

---

### Task 12: End-to-end flow, backfill script, docs and gate

**Files:**
- Create: `tests/e2e/hr-flow.spec.ts`, `scripts/backfill-role-permissions.ts`, `docs/modules/hrm.md`
- Modify: `package.json` (`db:backfill-roles`), `docs/modules/core.md` (new permissions, context enrichers, files, link rules, new error codes, Known limitations), `docs/architecture/09-development-plan.md` (Phase 2A status), `docs/architecture/08-risk-register.md` (uploads without AV, enricher cache staleness, unverified-import data quality, exit does not disable login), `README.md`, `.github/workflows/ci.yml` (none needed unless a new service appears)
- Test: `tests/e2e/hr-flow.spec.ts`

**Interfaces:**
- `scripts/backfill-role-permissions.ts`: idempotent; for every tenant grants any missing permission codes at scope `all` to its `owner` and `business_admin` roles (the two roles defined as "holds everything"), prints counts, never touches other roles; refuses to run when `NODE_ENV=production` unless `--yes` is passed. Unit-test its core function `missingGrants(existing, catalog)`.

- [ ] **Step 1: Write the e2e** (same harness as `auth-and-invite.spec.ts`; throwaway DB, Mailpit): owner creates a department and designation; creates two employees in different departments; uploads a PDF document and a photo; starts and completes a resignation for one; imports a 3-row CSV; invites a login for an employee, accepts it in a fresh context, and as that department manager asserts: sees only their department's employee, sees no NIC/bank fields, gets a not-found page for the other department's employee URL, the Users settings item is absent.
- [ ] **Step 2: Run to confirm failure** (`npm run test:e2e`).
- [ ] **Step 3: Implement** the script, docs (`hrm.md`: purpose, tables, permissions and template mapping, scope semantics, sensitive-field rules, file rules, lifecycle state machine, import contract, events, error codes, known limitations incl. P4/P5/P7, no AV, rehire), and update the other docs; the docs test (`src/lib/envExample.test.ts`) must still pass with the new env vars and scripts.
- [ ] **Step 4: Run the gate:** `npm run lint && npm run typecheck && npm run depcheck && npm run test && npm run test:integration && npm run build && npm run db:rls-check && npm run test:e2e`; then a fresh-clone check in a temp directory with a throwaway database (README steps) including `npm run db:migrate` and `npm run seed`.
- [ ] **Step 5: Commit** `test(e2e): HR flow` and `docs: HRM module, Phase 2A status`.

**Phase 2A gate:** all of the above green; department-manager scope proven by `hrm-scope.test.ts` and the e2e; no cross-tenant read of any HRM table (tenant-isolation harness extended with employees and documents); a fresh clone runs migrate, seed, dev and the HR flow. Then write the **2B** plan (leave, holidays, approvals, event bus consumer, HR reports, PDPA inventory).
