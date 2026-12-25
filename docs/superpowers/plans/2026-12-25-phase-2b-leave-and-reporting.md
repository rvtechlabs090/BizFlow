# BizOS Phase 2B (Leave and Reporting) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A business can run leave end to end: leave types and entitlement policies, a holiday calendar, leave balances, apply/approve/reject/cancel with a department-manager approval flow, an event consumer that reacts to `EmployeeJoined`/`EmployeeExited`, HR reports (with safe CSV export), and a drafted PDPA personal-data inventory.

**Architecture:** Everything lives in `src/modules/hrm` (new tables under `hrm/db/schema`, services/repos/validation as in 2A) on top of core. `core` gains one HR-agnostic piece: an **outbox consumer** (handler registry + batch processor) so modules react to domain events without importing each other. A generic `approval_steps` log records every approval decision. Leave dates are calendar `YYYY-MM-DD` strings; working days are computed from the tenant's weekly-off days and holiday calendar. No new services, no pg-boss yet: the consumer is a function plus a script/route that a scheduler can call.

**Tech Stack:** Unchanged (Next.js 16, Drizzle, PostgreSQL 16, Zod, Vitest, Playwright). No new dependencies.

**Spec:** `docs/architecture/` (03 §5.4 leave tables, 05 approvals/scope matrix and the `approveLeave` sketch, 06 events, 02 §7 request lifecycle, 09 §Phase 2B), `docs/modules/hrm.md` and `docs/modules/core.md` (what exists after 2A), `docs/superpowers/plans/2026-12-25-phase-2a-organisation-and-people.md` (conventions, rulings P1-P8 and the standing rulings in hrm.md §12-13). This is plan **2B**; attendance/payroll consumption of leave is Phase 3/4.

## Global Constraints

All Phase 1 and Phase 2A Global Constraints still bind (RLS expression and FORCE RLS, tenant id only from the session, UUIDv7 ids, `created_at/updated_at`, enums as `text`+CHECK, composite tenant FKs with `UNIQUE (tenant_id, id)` on parents, module boundaries, audit in the same transaction, permissions not role names, `assertModule` then `assertPermission` first, out-of-scope rows are **404 `NotFoundError`** never 403, UI patterns). Additionally:

- New tables (all tenant-owned, RLS, in `rlsTables`): `hrm_settings`, `leave_types`, `leave_policies`, `leave_balances`, `leave_requests`, `holidays`, `approval_steps`. Columns follow [03 §5.4] where it lists them; where this plan states a column, the plan wins.
- Permission codes (all `moduleCode: "hrm"`): `hrm.leave.apply` (own record only, unscoped code), `hrm.leave.read` (scoped), `hrm.leave.approve` (scoped), `hrm.leave.manage` (scoped; HR: apply on behalf, cancel anyone, adjust balances, open leave year), `hrm.leave.type.manage` (leave types, policies, settings), `hrm.holiday.read`, `hrm.holiday.manage`, `hrm.report.read` (scoped). Only the ones marked scoped have `supportsScope: true`. Role templates: owner/business_admin everything; `hr_manager` everything; `hr_officer` apply/read(all)/holiday.read/report.read(all); `department_manager` apply, read+approve at `department`, holiday.read, report.read at `department`; `employee` apply, read at `own`, holiday.read; payroll roles `holiday.read` + `leave.read` all + `report.read` all. The role-permission matrix golden test is updated.
- **Leave year = calendar year** (1 January to 31 December). A request may **not span two calendar years** (`LEAVE_SPANS_YEARS`); the applicant splits it.
- Day counting: working days between `from_date` and `to_date` inclusive, excluding the tenant's weekly-off days (`hrm_settings.weekly_off_days`, ISO weekday numbers 1=Mon..7=Sun, default `{6,7}`) and any `holidays` date. Half day: only when `leave_types.half_day_allowed`, only for a single-day request, counts 0.5, with `half_day_part` `first|second`. A request that counts 0 working days is rejected (`LEAVE_NO_WORKING_DAYS`). Days are stored as `numeric(4,1)`, handled as JS numbers in multiples of 0.5.
- Balance rule: `available = entitled + carried + adjusted - taken - pending`, where `pending` is the sum of `days` of that employee's `pending` requests for that type and year. A request is accepted only when `days <= available` (`LEAVE_INSUFFICIENT_BALANCE`) unless the leave type is `unpaid`/`allow_negative`. Approval moves days from pending to `taken`; rejection/cancel releases them.
- State machine: `pending -> approved | rejected | cancelled`; `approved -> cancelled` (by the applicant only while `from_date >= today`, or by `hrm.leave.manage` holders at any time). Nothing else. Every decision writes an `approval_steps` row and an audit row in the same transaction.
- **Self-approval is forbidden** (`SELF_APPROVAL`): the applicant can never approve or reject their own request, whatever their permissions. An approver must hold `hrm.leave.approve` with scope covering the applicant (department/branch/all), found via the 2A `findEmployeeInScope` scope machinery.
- Leave dates: employees (own-record applicants) cannot start a request before today (tenant timezone) except HR via `hrm.leave.manage` (backdating); no request more than 366 days ahead; reason max 500 chars; exited employees cannot apply or be applied for (`EMPLOYEE_EXITED`).
- Domain events (outbox, same transaction): `LeaveApproved {requestId, employeeId, leaveTypeCode, fromDate, toDate, days, halfDayPart|null}`, `LeaveCancelled {requestId, employeeId, fromDate, toDate}`. Nothing outside hrm consumes them yet.
- Sri Lankan holiday and leave **templates are unverified drafts** (explicit UI/doc wording); poya days and movable holidays are never hard-coded.
- CSV exports: every cell that starts with `=`, `+`, `-`, `@`, tab or CR is prefixed with `'`; `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`; UTF-8 with BOM.
- The PDPA inventory is a **draft for legal review**; it is documentation plus a guard test, not legal advice.

## Planning calls (rulings made while writing this plan; each costs little to reverse)

- **Q1** The outbox consumer is a **batch processor** (`processOutboxBatch`) callable from a script (`npm run events:process`) and from a secret-protected internal route; scheduling (cron/pg-boss) is left to deployment. It iterates active tenants and processes each tenant's pending events inside `withTenant` (the outbox is RLS-protected), using `FOR UPDATE SKIP LOCKED`, `attempts` as a poison guard (`MAX_ATTEMPTS = 5`, then left unprocessed with an error log and counted in the result), and **at-least-once** delivery: handlers must be idempotent.
- **Q2** Handlers are registered by modules through core's `registerEventHandler(type, name, handler)` at bootstrap (same pattern as context enrichers); a handler receives `(tx, event)` with `event = {id, tenantId, type, payload}` and writes audit rows with a null actor (`system`).
- **Q3** Entitlement = the best matching `leave_policies` row (employment type match or null, highest `min_tenure_months` not exceeding the employee's tenure on 1 January of the year), else `leave_types.annual_days`. No payroll/attendance coupling.
- **Q4** Balances are created lazily (`ensureBalance`) when first needed, by the `EmployeeJoined` handler (pro-rated by remaining months, rounded to the nearest 0.5, for `accrual_method = 'prorated'` types only), and by the explicit HR action `openLeaveYear(year)` (carry-forward = `min(previous remaining, carry_forward_max)`; idempotent; previews first).
- **Q5** `requires_document_after_days` is stored and displayed ("a medical certificate is needed for more than N days") but **not enforced** in 2B (document attachment on leave requests is deferred); the UI says so.
- **Q6** No emails on leave events in 2B (in-app lists only); notification email is deferred to the notification phase.

## Review Focus

Failure modes the spec implies but no obvious task test would otherwise cover (each pinned by a test in the owning task):

1. **Approval over-reach and self-approval** → a department manager approves/rejects only their department's requests; a direct URL/id for another department's request is 404; nobody approves their own request even with `all` scope; an employee without `hrm.leave.approve` cannot decide; a manager who is also a requester (own leave) needs a different approver. *(Tasks 5, 6)*
2. **Balance and overlap races** → 20 concurrent applies for the same days never exceed the balance; two concurrent approvals/cancels of one request settle once; overlapping requests of one employee are refused (including half days on the same day, different parts allowed); approve after the balance was adjusted down fails cleanly. *(Task 5)*
3. **Date edge cases** → ranges across weekends/holidays/weekly-off configuration, a holiday on a weekend, half day on a weekend/holiday, a request across 31 Dec/1 Jan, leap day, inverted ranges, dates beyond the horizon, tenant timezone at midnight UTC+5:30. *(Tasks 4, 5)*
4. **Event consumer** → a failing handler does not block others; an event is not processed twice by two concurrent consumers; a poison event stops after 5 attempts and does not loop; events of tenant A never run in tenant B's context; handlers are idempotent when an event is redelivered. *(Task 1, 6)*
5. **Report leakage and export injection** → a department manager's HR reports contain only their department's employees; sensitive fields (NIC/DOB/bank) never appear in any report or export; CSV cells starting with `=+-@` are neutralised; exports of another scope/tenant 404. *(Task 8)*

---

## File Structure (Phase 2B)

```
src/lib/env.ts                         + EVENTS_CRON_SECRET (optional)
src/modules/core/
  events/       registry.ts consumer.ts repo/outboxRepo.ts (new)  -> exported from index.ts
src/modules/hrm/
  db/schema/    leave.ts holidays.ts settings.ts approvals.ts (new)  index.ts (+exports)
  repo/         leaveTypeRepo.ts leaveRepo.ts balanceRepo.ts holidayRepo.ts settingsRepo.ts approvalRepo.ts reportRepo.ts
  service/      leaveTypes.ts holidays.ts leave.ts leaveBalances.ts leaveHandlers.ts reports.ts workingDays.ts
  validation/   leaveSchemas.ts holidaySchemas.ts reportSchemas.ts
src/app/(app)/  leave/ (my leave, apply, approvals, team calendar, types, balances)  holidays/  reports/hr/
src/app/api/    hrm/reports/[name]/route.ts  internal/events/route.ts
src/app/_lib/bootstrap.ts              + registers hrm event handlers
drizzle/        00xx_hrm_leave_schema.sql 00xx_hrm_leave_rls_fks.sql (next free numbers)
scripts/        process-events.ts
tests/integration/ events-consumer.test.ts hrm-leave-*.test.ts hrm-holidays.test.ts hrm-reports.test.ts pdpa-inventory.test.ts
tests/e2e/      leave-flow.spec.ts
docs/modules/hrm.md (+ leave, events, reports)  docs/compliance/pdpa-data-inventory.md (new)
```

---

### Task 1: Core outbox consumer (event handler registry + batch processor)

**Files:**
- Create: `src/modules/core/events/registry.ts`, `src/modules/core/events/consumer.ts`, `src/modules/core/events/repo/outboxRepo.ts`, `scripts/process-events.ts`, `src/app/api/internal/events/route.ts`
- Modify: `src/modules/core/index.ts`, `src/lib/env.ts` (+`EVENTS_CRON_SECRET`, optional min 32 chars), `package.json` (`"events:process": "tsx scripts/process-events.ts"`), `.env.example`, `docs/modules/core.md`
- Test: `tests/integration/events-consumer.test.ts`, `src/modules/core/events/registry.test.ts`

**Interfaces:**
- Produces: `registerEventHandler(type: string, name: string, handler: (tx: Tx, event: OutboxEvent) => Promise<void>): void` (idempotent by `(type, name)`), `clearEventHandlers(): void` (tests), `type OutboxEvent = { id: string; tenantId: string; type: string; payload: unknown }`, `processOutboxBatch(opts?: { db?: Db; limitPerTenant?: number; tenantIds?: string[] }): Promise<{ tenants: number; processed: number; failed: number; poisoned: number }>`.
- Rules: for each active tenant, inside `withTenant`, select unprocessed events with `attempts < MAX_ATTEMPTS (5)` `ORDER BY created_at, id FOR UPDATE SKIP LOCKED LIMIT n`; for each event run every handler registered for its type in a **savepoint**; if all succeed set `processed_at = now()`; if any fails roll back that event's savepoint, increment `attempts`, log a structured error (type, id, handler name, message only), continue; events with no registered handler are marked processed (nothing subscribes yet). The route requires `Authorization: Bearer <EVENTS_CRON_SECRET>` (constant-time compare; 404 if the env var is unset; never reveals why on failure) and returns the counts as JSON; `Cache-Control: no-store`.

- [ ] **Step 1: Write failing tests:** a registered handler receives the event in the event's tenant context (a read of another tenant's row inside the handler returns nothing); two events, handler fails on the first -> first not processed with `attempts = 1`, second processed; a handler failing 5 times -> `attempts = 5`, no more tries, result counts it as `poisoned`; two concurrent `processOutboxBatch` calls (separate connections) process each event exactly once (handler counter); unhandled types marked processed; redelivery (reset `processed_at`) runs handlers again (at-least-once, documented); route 404 without env secret, 401 with wrong bearer, 200 with the right one.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** registry, repo (raw SQL with `FOR UPDATE SKIP LOCKED` is allowed in core's repo), consumer, script, route; export from `core/index.ts`; document in core.md.
- [ ] **Step 4: Verify** `npm run lint && npm run typecheck && npm run depcheck && npm run test && npm run test:integration`.
- [ ] **Step 5: Commit** `feat(core): outbox event consumer`.

---

### Task 2: HRM leave schema, permissions, role templates, navigation

**Files:**
- Create: `src/modules/hrm/db/schema/{leave,holidays,settings,approvals}.ts`, two migrations (generated + hand-written RLS/FKs, next free journal numbers)
- Modify: `src/modules/hrm/db/schema/index.ts`, `drizzle.config.ts` (only if the schema glob needs it), `src/modules/core/db/rls.ts` (`rlsTables`), `src/modules/core/authz/catalog.ts` (8 codes), `src/modules/core/authz/roleTemplates.ts`, navigation config (`/leave`, `/holidays`, `/reports/hr` items, module `hrm`, with the permission each needs), permission-matrix golden test, `tests/integration/rls-coverage.test.ts` / tenant-isolation harness lists
- Test: `tests/integration/hrm-leave-schema.test.ts`

**Interfaces:**
- Produces (columns; all with `tenant_id`, `id`, `created_at/updated_at` unless noted):
  - `hrm_settings`: `tenant_id` PK-ish (`UNIQUE(tenant_id)`), `weekly_off_days smallint[] not null default '{6,7}'` CHECK values 1..7, non-empty not required.
  - `leave_types`: `name` 1-60, `code` `[A-Z0-9_]{1,20}` UNIQUE per tenant (case-insensitive via lower index), `paid boolean default true`, `accrual_method` CHECK `annual|prorated`, `annual_days numeric(4,1) >= 0`, `carry_forward_max numeric(4,1) >= 0 default 0`, `requires_document_after_days smallint null`, `half_day_allowed boolean default false`, `allow_negative boolean default false`, `active boolean default true`, `sort_order smallint default 0`.
  - `leave_policies`: `leave_type_id` (composite FK), `employment_type text null` (same CHECK values as `employees.employment_type` when set), `min_tenure_months smallint default 0 >= 0`, `days numeric(4,1) >= 0`, UNIQUE `(tenant_id, leave_type_id, coalesce(employment_type,''), min_tenure_months)`.
  - `leave_balances`: `employee_id`, `leave_type_id` (composite FKs), `year smallint` CHECK 2000..2100, `entitled/taken/adjusted/carried numeric(5,1)` (`adjusted` may be negative; others `>= 0`), UNIQUE `(tenant_id, employee_id, leave_type_id, year)`.
  - `leave_requests`: `employee_id`, `leave_type_id`, `from_date date`, `to_date date`, CHECK `to_date >= from_date`, `half_day_part text null` CHECK `first|second`, `days numeric(4,1) > 0`, `reason text null (<=500)`, `status` CHECK `pending|approved|rejected|cancelled`, `decided_by uuid null` (user), `decided_at`, `decision_note text null`, `cancelled_by uuid null`; index `(tenant_id, employee_id, from_date)`, `(tenant_id, status)`; CHECK `(half_day_part is null) or (from_date = to_date)`.
  - `holidays`: `holiday_date date`, `name` 1-100, `type` CHECK `public|mercantile|poya|company`; UNIQUE `(tenant_id, holiday_date, lower(name))`.
  - `approval_steps`: `entity_type text` CHECK `leave_request` (extensible), `entity_id uuid`, `step_no smallint default 1`, `actor_user_id uuid`, `actor_employee_id uuid null`, `decision` CHECK `approved|rejected|cancelled|submitted`, `note text null`, `decided_at timestamptz default now()`; index `(tenant_id, entity_type, entity_id)`.
- Consumes: 2A helpers (`columns.ts` tenant/timestamps helpers, hand-written migration pattern from 0009).
- Permissions: the 8 codes in Global Constraints, with short English descriptions, e.g. `hrm.leave.apply` "Apply for leave (own record)".

- [ ] **Step 1: Write failing tests:** every new table has ENABLE+FORCE RLS and is in `rlsTables`; cross-tenant FK (`leave_requests` -> another tenant's employee/leave type) rejected; CHECKs (to_date < from_date, half day on a range, negative entitled, bad status, bad weekly-off value 8, duplicate balance, duplicate leave type code case-insensitively); role-template golden updated and a test that `employee` gets `hrm.leave.apply` + `hrm.leave.read` at `own` + `hrm.holiday.read` and no `approve`; `department_manager` has `approve`/`read`/`report.read` at `department`.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** schema, generate the migration, hand-write RLS + composite FKs, catalog and templates, nav items, `rlsTables`.
- [ ] **Step 4: Verify** full gate set incl. `npm run db:rls-check` against a throwaway DB if the script allows, else the rls-coverage test.
- [ ] **Step 5: Commit** `feat(hrm): leave, holiday, approval schema and permissions`.

---

### Task 3: Leave types, policies and HRM settings (service + UI)

**Files:**
- Create: `src/modules/hrm/{repo/leaveTypeRepo.ts,repo/settingsRepo.ts,service/leaveTypes.ts,validation/leaveSchemas.ts}`, `src/app/(app)/leave/types/{page.tsx,actions.ts,_components/*}`
- Modify: `src/modules/hrm/index.ts`, `src/app/_lib/errorMessages.ts` (append), docs later (Task 10)
- Test: `tests/integration/hrm-leave-types.test.ts`, `src/modules/hrm/validation/leaveSchemas.test.ts`

**Interfaces:**
- Produces: `listLeaveTypes(ctx, opts?: { includeInactive?: boolean }): Promise<LeaveType[]>` (needs `hrm.leave.read` OR `hrm.leave.apply`), `createLeaveType(ctx, input)`, `updateLeaveType(ctx, id, patch)`, `deactivateLeaveType(ctx, id)` / `activateLeaveType`, `listPolicies(ctx, leaveTypeId)`, `upsertPolicy(ctx, leaveTypeId, input)`, `deletePolicy(ctx, id)`, `getHrmSettings(ctx): Promise<{ weeklyOffDays: number[] }>` (readable by any hrm leave/holiday reader), `updateHrmSettings(ctx, { weeklyOffDays })`, `seedLeaveTemplate(ctx): Promise<{ created: string[] }>` (idempotent by code), `resolveEntitlement(tx, employee: {employmentType, joinedOn}, type, policies, year): number` (pure, exported for tests). All writes need `hrm.leave.type.manage`.
- Sri Lankan template (unverified draft, UI text says "Draft template: confirm against your policy and the Shop and Office Employees Act"): `ANNUAL` 14 days prorated, carry 0; `CASUAL` 7 days annual; `SICK` 7 days annual (`requires_document_after_days = 2`); `NOPAY` unpaid, `allow_negative = true`, `annual_days = 0`; `HALF` not needed (half-day is a flag).
- Rules: code immutable after creation; a type with any request or balance cannot be deleted (only deactivated; there is no delete); deactivating hides it from the apply form but old requests keep working; `annual_days`/`carry_forward_max` multiples of 0.5; audit `leave_type.created|updated|deactivated|activated`, `leave_policy.upserted|deleted`, `hrm_settings.updated` (before/after of the changed fields).

- [ ] **Step 1: Write failing tests:** CRUD with permission checks (a plain employee can list active types but not create); duplicate code (case-insensitive) -> `LEAVE_TYPE_CODE_TAKEN`; code cannot change; half-day increments rejected (`1.3`); `resolveEntitlement`: policy by employment type beats null, higher tenure band wins, falls back to `annual_days`, tenure measured on 1 Jan of the year; `seedLeaveTemplate` twice creates once; settings weekly-off validation (1..7, duplicates collapsed, sorted); cross-tenant ids -> NotFoundError; malformed ids -> NotFoundError.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** repo/service/validation and the page (list with edit dialogs, policy sub-table, settings card with weekly-off checkboxes, "Add Sri Lankan draft template" button with ConfirmDialog; accessible tables with captions).
- [ ] **Step 4: Verify** full gate set.
- [ ] **Step 5: Commit** `feat(hrm): leave types, policies and settings`.

---

### Task 4: Holidays and working-day calculation (service + UI)

**Files:**
- Create: `src/modules/hrm/{repo/holidayRepo.ts,service/holidays.ts,service/workingDays.ts,validation/holidaySchemas.ts}`, `src/app/(app)/holidays/{page.tsx,actions.ts,_components/*}`
- Modify: `src/modules/hrm/index.ts`, `src/app/_lib/errorMessages.ts`
- Test: `tests/integration/hrm-holidays.test.ts`, `src/modules/hrm/service/workingDays.test.ts`

**Interfaces:**
- Produces: `listHolidays(ctx, year: number): Promise<Holiday[]>` (needs `hrm.holiday.read`), `createHoliday(ctx, { date, name, type })`, `updateHoliday(ctx, id, patch)`, `deleteHoliday(ctx, id)`, `seedHolidayTemplate(ctx, year): Promise<{ created: number }>` (needs `hrm.holiday.manage`; idempotent; **only fixed-date** entries: 4 Feb Independence Day, 1 May May Day, 25 Dec Christmas Day — marked type `public`, UI says poya, Vesak, Eid, Deepavali etc. vary yearly and must be added by hand), and the pure `countWorkingDays(range: { from: string; to: string }, weeklyOffDays: number[], holidayDates: ReadonlySet<string>, half?: boolean): number` plus `isWorkingDay(dateIso, weeklyOffDays, holidayDates)`; a service helper `workingDaysFor(tx, tenantId, from, to, half)` used by Task 5 (loads settings + holidays in range, one query each).
- Rules: dates are ISO strings with no timezone conversion; `weekday` computed in UTC from the ISO string (so it is independent of server time zone); holiday year filter by date range; a holiday on a weekly-off day is stored but counts once (not double-subtracted); audit `holiday.created|updated|deleted`; deleting a holiday that falls inside an **approved** future leave request does not recompute that request's days (documented: approved days are fixed; HR can cancel and re-apply).

- [ ] **Step 1: Write failing tests:** `countWorkingDays`: Mon-Fri range across a weekend = 5 for a Mon..Sun week; holiday in range reduces count; holiday on Saturday does not reduce Mon-Fri count; weekly-off `{7}` (Mon-Sat week) counts Saturdays; single day = 1, half = 0.5; weekend single day = 0; leap day 2028-02-29 counts; range across 31 Dec/1 Jan counts both; inverted range throws; ranges over 400 days rejected. Integration: duplicate holiday (same date+name, case-insensitive) -> `HOLIDAY_EXISTS`; template seeding idempotent; `hrm.holiday.read` holders list, only managers write; cross-tenant isolation; invalid dates (`2026-02-30`) rejected; list ordered by date.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** the pure calculators first (exhaustively unit-tested), then repo/service/page (year selector, add/edit/delete dialogs, template button).
- [ ] **Step 4: Verify** full gate set.
- [ ] **Step 5: Commit** `feat(hrm): holiday calendar and working-day calculation`.

---

### Task 5: Leave requests service (apply, approve, reject, cancel, list)

**Files:**
- Create: `src/modules/hrm/{repo/leaveRepo.ts,repo/balanceRepo.ts,repo/approvalRepo.ts,service/leave.ts,service/leaveBalances.ts}` (balances: `ensureBalance` and read helpers only here; year opening is Task 6)
- Modify: `src/modules/hrm/index.ts`, `src/app/_lib/errorMessages.ts`, `src/modules/hrm/validation/leaveSchemas.ts`
- Test: `tests/integration/hrm-leave.test.ts`, `tests/integration/hrm-leave-scope.test.ts`

**Interfaces:**
- Consumes: Task 3 (`resolveEntitlement`, types), Task 4 (`workingDaysFor`), 2A (`findEmployeeInScope`, `scopeFilterFor`, `lockTenantScope`, tenant `todayIn`, `publishEvent`, `recordAudit`).
- Produces: `applyLeave(ctx, input: { employeeId?: string; leaveTypeId: string; fromDate: string; toDate: string; halfDayPart?: 'first'|'second'; reason?: string }): Promise<LeaveRequest>` (omitted `employeeId` = the caller's own linked employee; an explicit other id needs `hrm.leave.manage` scoped over that employee), `decideLeave(ctx, id, input: { decision: 'approve'|'reject'; note?: string })`, `cancelLeave(ctx, id, input?: { note?: string })`, `listLeaveRequests(ctx, filter: { status?, employeeId?, departmentId?, from?, to?, mine?: boolean, page?, pageSize? })` (scoped by `hrm.leave.read`; `mine` = own record), `listPendingApprovals(ctx)` (requests the caller may decide: `hrm.leave.approve` scope, excluding own), `getLeaveRequest(ctx, id)` (with the approval history), `getMyBalances(ctx, year?)` and `getEmployeeBalances(ctx, employeeId, year?)` (needs `hrm.leave.read` over that employee), `adjustBalance(ctx, employeeId, leaveTypeId, year, delta, note)` (needs `hrm.leave.manage`; note required; delta multiples of 0.5; audit before/after).
- Rules: apply: validate dates (horizon, no year span, not before today unless `leave.manage`), type active, half-day allowed, working days > 0, employee active (not exited), **no overlap** with the employee's pending/approved requests (a `first` half and a `second` half on one date do not overlap each other); take `lockTenantScope(tx, tenantId, "leave:<employeeId>")` before reading balance/overlap so applies/decisions of one employee serialise; `ensureBalance` then check `available`; insert `pending` + `approval_steps(submitted)` + audit `leave.requested`. Decide: load the request `FOR UPDATE`, find the applicant via `findEmployeeInScope`-style scope check with `hrm.leave.approve` (404 if out of scope), reject `SELF_APPROVAL` when `request.employee_id = ctx.employeeId` (checked before anything else is revealed beyond existence), state machine check (`LEAVE_NOT_PENDING`), re-check balance at approval time under the employee lock, move `pending -> taken` on approve, write `approval_steps`, audit `leave.approved|rejected`, publish `LeaveApproved` on approve. Cancel: pending by applicant or `leave.manage`; approved by applicant while `from_date >= today`, or `leave.manage` any time; releases/returns days; audit `leave.cancelled`; publish `LeaveCancelled` for approved ones. Own-scope readers see only their own requests; `leave.read` at department sees department employees. Sensitive-employee fields never appear (only name/number).

- [ ] **Step 1: Write failing tests:** (Review Focus 1-3) apply ok -> pending with balance reduced in `available`; insufficient balance; unpaid type allows negative; weekend-only range -> `LEAVE_NO_WORKING_DAYS`; holiday excluded; half day rules (type disallows; range with half; `first`+`second` same day both allowed, two `first` conflict); overlap refused; year span refused; past start refused for employee, allowed for HR; far-future refused; exited employee refused; inactive type refused; dept manager approves own-department request, a request of another department -> `NotFoundError` on approve and on `getLeaveRequest`; manager cannot approve their own request even with `all` scope (`SELF_APPROVAL`); employee without approve permission denied; HR (all) approves anyone but not self; double approve -> `LEAVE_NOT_PENDING`; approve after balance adjusted below -> `LEAVE_INSUFFICIENT_BALANCE`; reject releases pending; cancel flows by applicant/HR incl. after-start restriction; approval history rows written in order; audit rows and outbox events (`LeaveApproved`/`LeaveCancelled`) exist exactly once; **20 concurrent applies** of the same days on separate pool connections leave `taken + pending <= entitlement` and exactly floor(balance/days) succeed; **two concurrent approvals** of one request: one wins; concurrent approve vs cancel settles to one terminal state with consistent balances; cross-tenant and malformed ids -> `NotFoundError`; `adjustBalance` requires manage + note, delta granularity, audit; `listPendingApprovals` excludes own and out-of-scope.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** repos (scope predicate built in the repo as in 2A employeeRepo), services, validation, error codes with friendly messages (`SELF_APPROVAL`, `LEAVE_NOT_PENDING`, `LEAVE_INSUFFICIENT_BALANCE`, `LEAVE_NO_WORKING_DAYS`, `LEAVE_OVERLAP`, `LEAVE_SPANS_YEARS`, `LEAVE_TYPE_INACTIVE`, `LEAVE_HALF_DAY_NOT_ALLOWED`, `LEAVE_DATE_RANGE`).
- [ ] **Step 4: Verify** full gate set.
- [ ] **Step 5: Commit** `feat(hrm): leave requests, approvals and balances`.

---

### Task 6: Leave balances lifecycle and event handlers (year opening, joiner seeding, leaver cleanup)

**Files:**
- Create: `src/modules/hrm/service/leaveHandlers.ts`
- Modify: `src/modules/hrm/service/leaveBalances.ts` (+`previewLeaveYear`, `openLeaveYear`), `src/modules/hrm/index.ts` (export `hrmEventHandlers` or a `registerHrmEventHandlers()`), `src/app/_lib/bootstrap.ts` (register handlers; the bootstrap guard test must keep passing), `src/app/_lib/errorMessages.ts`
- Test: `tests/integration/hrm-leave-year.test.ts`, `tests/integration/hrm-leave-events.test.ts`

**Interfaces:**
- Consumes: Task 1 (`registerEventHandler`, `processOutboxBatch`), Task 5 (`ensureBalance`, repos), Task 3 (`resolveEntitlement`).
- Produces: `previewLeaveYear(ctx, year): Promise<{ year: number; employees: number; balancesToCreate: number; carryForwardTotal: number }>`, `openLeaveYear(ctx, year): Promise<{ created: number; skippedExisting: number }>` (needs `hrm.leave.manage` at `all` scope; year must be the current or next calendar year; idempotent; takes the `employees` lock then `leave-year:<year>`; for every `active|on_notice` employee and active type creates the balance: `entitled = resolveEntitlement`, `carried = min(max(prev.entitled+prev.carried+prev.adjusted-prev.taken, 0), carry_forward_max)` from the previous year's balance if any; audit `leave_year.opened` with counts), `registerHrmEventHandlers(): void` registering `("EmployeeJoined","hrm.leave.seed_balances")` and `("EmployeeExited","hrm.leave.cleanup")` via core's registry.
- Handler rules (idempotent, system actor audit rows): `EmployeeJoined {employeeId, joinedOn}`: for the joining year (year of `joinedOn`, or the current year if later) create missing balances for active types: `annual` types get the full entitlement, `prorated` types get `entitlement * remainingMonths/12` where `remainingMonths = 12 - (joinMonth - 1)` (join in month `m` counts from `m`), rounded to the nearest 0.5; existing balances untouched. `EmployeeExited {employeeId, leftOn}`: every `pending` request of that employee becomes `cancelled` with `decision_note = 'Employee exited'` (balances released, `approval_steps(cancelled)`, audit with null actor); approved requests that start after `leftOn` are cancelled likewise (with `LeaveCancelled` events published); approved requests on/before `leftOn` untouched; re-running changes nothing.

- [ ] **Step 1: Write failing tests:** `openLeaveYear` creates balances for all active employees x types, carry-forward capped, negative remaining carries 0, idempotent second run, requires `leave.manage` at all (department-scope manager denied), refuses a year far in the past/future; preview matches the result; joiner handler via `processOutboxBatch`: employee created -> after processing balances exist with the prorated value (join 1 Jul on 14-day prorated = 7.0, mid-month rounding to 0.5), full for `annual` types; redelivery creates nothing new; exit handler cancels pending and future approved, leaves past approved, publishes `LeaveCancelled`, releases balances; handlers write audit rows with a null actor; a handler failure for one employee does not block another event; two tenants' events processed in the right context; the bootstrap guard still passes with handler registration; processing an `EmployeeJoined` for an employee deleted/unknown is a no-op (no throw loop).
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** year opening and handlers; register at bootstrap.
- [ ] **Step 4: Verify** full gate set.
- [ ] **Step 5: Commit** `feat(hrm): leave year opening and event handlers`.

---

### Task 7: Leave UI (my leave, apply, approvals, team calendar, balances)

**Files:**
- Create: `src/app/(app)/leave/page.tsx` (my leave: balances cards, request table, "Apply" button), `src/app/(app)/leave/apply/page.tsx`, `src/app/(app)/leave/approvals/page.tsx`, `src/app/(app)/leave/calendar/page.tsx` (month view as an accessible table: employees x days, scoped by `hrm.leave.read`, plus holidays), `src/app/(app)/leave/balances/page.tsx` (HR: pick employee, show/adjust balances; open-year action with preview + ConfirmDialog), `src/app/(app)/leave/actions.ts`, shared `_components/*` (`ApplyForm`, `RequestTable`, `DecisionDialog`, `BalanceCards`, `helpers.ts` with pure parsing/format helpers)
- Modify: nav config only if Task 2 left placeholders, `src/app/_lib/errorMessages.ts` if codes are missing
- Test: `src/app/(app)/leave/_components/helpers.test.ts`, `tests/integration/hrm-leave-calendar.test.ts` (service-level calendar query: add `listLeaveCalendar(ctx, month: 'YYYY-MM'): Promise<{ employeeId, name, requests: { from, to, days, halfDayPart, typeCode }[] }[]>` to `service/leave.ts` in this task; scoped, approved requests only, holidays excluded from the response because the page fetches them separately)

**Interfaces:**
- Consumes: Task 5/6 services. Every action calls `getCtxOrRedirect()` first, then `runAction` + `friendlyFailure` + `revalidatePath`; ids validated as UUID before the service (non-UUID -> `notFound()` in pages / "not found" failure in actions); pages use `orForbidden`; apply form previews the computed working days client-side **only as a hint** (server authoritative) via a server action `previewLeaveDays(ctx, {from,to,half})` returning `{ days, nonWorkingReasons }` (needs `hrm.leave.apply` or `manage`).
- Rules: employees without a linked employee record see a clear empty state ("Your login is not linked to an employee record. Ask HR."); approvals list shows applicant, type, dates, days, reason, balance after approval; approve/reject through a `DecisionDialog` (reject requires a note ≥ 3 chars); cancel through `ConfirmDialog`; HR apply-on-behalf adds an employee picker (only for `leave.manage`); no sensitive employee fields anywhere; tables have captions; dates through `formatDate`; the approvals page and calendar 404/hide for users lacking the permissions.

- [ ] **Step 1: Write failing tests:** pure helpers (month grid builder incl. 28/29/30/31-day months and Monday-start weeks, day status labels, form value echo/parsing, query parsing with bounds); `listLeaveCalendar` scope (department manager sees only their department's people; own-scope employee sees only themselves; other tenant none; only approved requests; month boundary overlap included).
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** pages, actions and components following the 2A employee UI patterns (read `src/app/(app)/employees/**` first); `npx next build` must pass.
- [ ] **Step 4: Verify** full gate set (`npm run build`).
- [ ] **Step 5: Commit** `feat(app): leave self-service, approvals and calendar`.

---

### Task 8: HR reports with safe CSV export

**Files:**
- Create: `src/modules/hrm/{repo/reportRepo.ts,service/reports.ts,validation/reportSchemas.ts}`, `src/modules/hrm/service/csv.ts` (pure `toCsv(rows, columns)` + `sanitizeCsvCell`), `src/app/(app)/reports/hr/{page.tsx,_components/*}`, `src/app/api/hrm/reports/[name]/route.ts`
- Modify: `src/modules/hrm/index.ts`, `src/app/_lib/errorMessages.ts` if needed
- Test: `tests/integration/hrm-reports.test.ts`, `src/modules/hrm/service/csv.test.ts`

**Interfaces:**
- Produces: `getReport(ctx, name: ReportName, params): Promise<{ columns: { key: string; label: string }[]; rows: Record<string, string | number | null>[]; generatedAt: string }>` for `ReportName = 'headcount' | 'joiners_leavers' | 'leave_summary' | 'leave_balances' | 'probation_due' | 'birthdays'`; all need `hrm.report.read` (scoped over `employees`); `headcount` (by department x status x employment type counts, `asOf` date optional), `joiners_leavers` (`from`,`to` ISO; joined and left employees with dates; no reasons), `leave_summary` (`year`; days taken/pending per department x leave type), `leave_balances` (`year`; per employee x type: entitled, carried, adjusted, taken, pending, available), `probation_due` (`withinDays` 1..90; employees whose `probation_ends_on` falls in the window and not confirmed), `birthdays` (`month`; employee number, name, day-of-month only — **no year, no full DOB**, and only for callers who hold `hrm.employee.sensitive.read`; otherwise 404 `NotFoundError`); `toCsv`, `sanitizeCsvCell(value: string): string`; route `GET /api/hrm/reports/[name]?format=csv&<params>` (401 no session, 404 unknown/unauthorized/out-of-scope, headers per Global Constraints, filename `<name>-<YYYYMMDD>.csv`).
- Rules: scope applied in `reportRepo` through the same employee scope predicate used by 2A lists (a department manager's reports include only their departments' employees); exited employees included in `joiners_leavers` and `headcount` history only as the report defines; no NIC/DOB/bank/salary/email/phone columns in any report except the birthday day-of-month; parameters validated by Zod with bounds (ranges <= 5 years); responses capped at 10 000 rows (`REPORT_TOO_LARGE` with a friendly message); queries are plain aggregates with tenant context from `withTenant`; the page renders each report in a tab with parameter form and "Download CSV".

- [ ] **Step 1: Write failing tests:** (Review Focus 5) department manager's `headcount` and `leave_balances` contain only their department; an `own`-scope employee gets 404 for reports (no `report.read`); HR `all` sees everyone; tenant B data never appears; no report column set contains `nic|dob|bank|email|phone|address` (assert exact column keys per report); `birthdays` hidden without sensitive.read and shows day-of-month only with it; `toCsv`/`sanitizeCsvCell`: `=SUM(A1)`, `+1`, `-2`, `@x`, leading tab/CR, quotes, commas, newlines, unicode, null; the route: wrong report name 404, CSV headers present, BOM, sanitised cell, bad params 400/validation message, other-scope 404; row cap; date params bounds; `joiners_leavers` includes boundary dates inclusive.
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Implement** repo/service/csv/route/page.
- [ ] **Step 4: Verify** full gate set.
- [ ] **Step 5: Commit** `feat(hrm): HR reports with CSV export`.

---

### Task 9: PDPA personal-data inventory (draft) with guard test

**Files:**
- Create: `docs/compliance/pdpa-data-inventory.md`, `tests/integration/pdpa-inventory.test.ts` (or a unit test under `src/` if it needs no DB: prefer reading the Drizzle schema objects)
- Modify: `docs/architecture/08-risk-register.md` (link the inventory, state legal review is pending), `README.md`/docs index if one lists docs

**Interfaces:**
- The inventory lists, per table holding personal data (users, memberships/invitations email, employees, employee_emergency_contacts, employment_history, employee_documents + files, lifecycle_cases, leave_requests (reason/decision notes), leave_balances, approval_steps notes, audit_logs (actor/ip), sessions (ip/user agent), outbox_events (employee ids)): each personal-data column, category (identity, contact, financial, government id, health-adjacent (sick leave reasons, medical documents), employment), purpose, lawful-basis **candidate** (contract / legal obligation / legitimate interest / consent — marked "to be confirmed by counsel"), who can read it (permission codes), where it appears (UI, exports, reports, audit), retention proposal (placeholders such as "employment + 6 years — confirm"), encryption/masking status, recipients/processors (hosting provider, email provider), cross-border transfer note, data-subject rights mapping (access/export, rectification, erasure/anonymisation feasibility and gaps — e.g. no erasure workflow yet), and known gaps. A header states: draft, not legal advice, needs legal review (risk G3).
- Guard test: for every column of the personal-data tables listed in a machine-readable block in the doc (fenced `json` block `{ "table": ["col", ...] }` named `inventory`), assert the column exists in the schema (no stale entries) AND every column of the **sensitive/personal set** (`employees`: all non-system columns; `employee_emergency_contacts`, `users`, `invitations`, `leave_requests` free-text columns) appears in the inventory or in an explicit `not_personal` list with a reason; adding a new column to those tables without updating the doc fails the test.

- [ ] **Step 1: Write the failing guard test** (fails until the doc exists and covers every column).
- [ ] **Step 2: Run to confirm failure.**
- [ ] **Step 3: Write the inventory** (read the schemas under `src/modules/core/db/schema` and `src/modules/hrm/db/schema`; do not guess columns).
- [ ] **Step 4: Verify** the guard test and lint/typecheck.
- [ ] **Step 5: Commit** `docs(compliance): draft PDPA data inventory with guard test`.

---

### Task 10: E2E flow, backfill, docs and the phase gate

**Files:**
- Create: `tests/e2e/leave-flow.spec.ts`
- Modify: `docs/modules/hrm.md` (leave, holidays, reports, events, rulings Q1-Q6 and every standing ruling made during execution), `docs/modules/core.md` (event consumer), `docs/architecture/09-development-plan.md` (2B implemented; final gate wording only after it ran), `docs/architecture/08-risk-register.md` (consumer is at-least-once and unscheduled; templates unverified; leave documents not enforced; no email notifications), `docs/architecture/10-decision-log.md` (D-xx: outbox consumer batch design), `package.json` if scripts missing, `scripts/backfill-role-permissions.ts` needs no change if it reads role templates (verify; add a test that existing tenants gain the new leave/report permissions idempotently without touching custom roles)
- Test: extend `tests/integration/backfill-roles.test.ts`

**Interfaces:**
- E2E (Playwright, port 3210, throwaway DB, per-run `FILE_STORAGE_DIR` as in 2A; add `EVENTS_CRON_SECRET` to the e2e env if the route is exercised): owner enables leave template + adds a holiday; creates an employee with a login for Eve (employee) and a department manager Dana for Eve's department (reuse 2A fixtures/patterns); Eve applies for leave (days computed, balance card shows pending), Dana (department manager) approves it (Eve's balance shows taken), Dana cannot see another department's request (404), Dana cannot approve her own request (needs the owner), Eve cancels a future approved request and the balance returns; `processOutboxBatch` run through the internal route seeds balances for a newly created employee; owner opens `/reports/hr`, headcount renders and the CSV download link responds with `attachment`; sensitive columns absent.
- Gate (all must pass and be recorded in the report): `npm run lint && npm run typecheck && npm run depcheck && npm run test && npm run test:integration && npm run build && npm run test:e2e`; the plan's own closing checks: `npm run db:rls-check` equivalent (rls-coverage test) includes every new table; migrations apply on an empty DB and on a DB already at the 2A head (apply 2A head, then the new migrations).

- [ ] **Step 1: Write the e2e spec and the backfill test extension.**
- [ ] **Step 2: Run to confirm they fail (or pass if features already exist) and fix gaps in earlier tasks' UI selectors only through the owning task's code.**
- [ ] **Step 3: Write the docs** from the code and the ledger rulings (read, do not guess).
- [ ] **Step 4: Run the full gate** and record the results in the report (state what was not run).
- [ ] **Step 5: Commit** `docs(hrm): phase 2B docs, e2e leave flow`.
