# 06 · Module Dependency Structure

Status: **Draft for review**

## 1. Modules

| Code | Name | Phase | Notes |
|---|---|---|---|
| `platform` | Platform administration | 7 (basic tenant creation needed in 1) | Global; separate portal |
| `core` | Tenancy, identity, RBAC, org structure, audit, files, notifications, settings | 1 | Always on; cannot be disabled |
| `hrm` | Employees, departments, designations, lifecycle, leave | 2 | Foundation for attendance/payroll |
| `attendance` | Attendance, shifts, overtime | 3 | Requires `hrm` |
| `payroll` | Salary, components, statutory rules, runs, payslips | 4 | Requires `hrm`; uses `attendance` if enabled |
| `crm` | Customers, leads, pipeline, follow-ups | 5 | Independent of HR modules |
| `self_service` | Employee portal | 6 | Thin UI over `hrm`, `attendance`, `payroll` |
| `reports` | Cross-module reporting and exports | grows per phase | Reads through each module's reporting interface |

## 2. Dependency graph

Arrows mean "depends on / may call".

```mermaid
flowchart TD
  core[core]
  hrm[hrm] --> core
  attendance[attendance] --> hrm
  attendance --> core
  payroll[payroll] --> hrm
  payroll -. optional .-> attendance
  payroll --> core
  crm[crm] --> core
  self[self_service] --> hrm
  self -. if enabled .-> attendance
  self -. if enabled .-> payroll
  reports[reports] --> core
  reports -. per module .-> hrm
  reports -. per module .-> attendance
  reports -. per module .-> payroll
  reports -. per module .-> crm
  platform[platform] --> core
```

Rules:
- **No cycles.** `core` depends on nothing in the list.
- `hrm` never imports `attendance` or `payroll`. When leave is approved, `hrm` publishes `LeaveApproved`; `attendance` subscribes and reflects it.
- `payroll` obtains attendance data through `attendance`'s public `PayrollInputsProvider` interface. If `attendance` is not enabled, payroll falls back to "full month unless no-pay days are entered manually".
- `crm` references users by `membership_id` and never imports HR tables.
- `reports` never reads other modules' tables directly; each module exposes `reporting/` query functions.
- A tenant cannot enable a module whose hard dependency is disabled (validated in the service and by the plan configuration).

## 3. Interfaces between modules

| Provider | Interface (public API) | Consumers |
|---|---|---|
| `core` | `getRequestContext`, `withTenant`, `audit.record`, `files.*`, `notifications.send`, `settings.get`, `events.publish/subscribe` | all |
| `hrm` | `employees.getById/list/getManagerChain`, `departments.listForManager`, `leave.getApprovedDays(period)`, events `EmployeeJoined`, `EmployeeExited`, `LeaveApproved` | attendance, payroll, self_service, reports |
| `attendance` | `getPayrollInputs(period, employeeIds)` returning paid days, no-pay days, approved OT minutes by rule; `lockPeriod/unlockPeriod`; events `AttendanceLocked` | payroll, self_service, reports |
| `payroll` | `getPayslipsForEmployee`, `getPayrollSummary(period)` | self_service, reports |

## 4. Feature flags and plan gating

- `modules` table lists codes and dependencies.
- `plan_modules` says what each plan includes; `tenant_modules` says what the tenant has switched on.
- Plan limits (`max_employees`, `max_users`, `max_branches`) are checked in the **service** when creating records; the UI only shows usage.
- Downgrade handling: modules stay readable for a grace period, writes are blocked, data is never deleted.

## 5. Build order implied by dependencies

`core → hrm → attendance → payroll → (self_service, reports) → crm → platform admin portal`.

CRM is moved later than payroll in the plan but is independent, so it can be built in parallel if a second developer is available. The architecture never needs to change for it, because it uses only `core`.

## 6. Enforcement

- `dependency-cruiser` config checked in CI: forbids imports that bypass a module's `index.ts`, forbids `hrm → attendance|payroll`, `core → anything`, `crm → hrm|attendance|payroll`.
- Each module owns its migrations folder section (prefix by module) so a module's tables are easy to find.
