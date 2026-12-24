# 04 · Entity Relationship Model

Status: **Draft for review** · Diagrams are Mermaid (render in GitHub, VS Code, or mermaid.live). Column detail lives in 03; here we show entities and relationships. Every entity except those marked *(global)* carries `tenant_id`.

## 1. Platform, tenancy and subscriptions

```mermaid
erDiagram
  TENANTS ||--o{ SUBSCRIPTIONS : has
  PLANS ||--o{ SUBSCRIPTIONS : "subscribed as"
  PLANS ||--o{ PLAN_MODULES : includes
  MODULES ||--o{ PLAN_MODULES : "offered in"
  TENANTS ||--o{ TENANT_MODULES : activates
  MODULES ||--o{ TENANT_MODULES : "activated as"
  SUBSCRIPTIONS ||--o{ SUBSCRIPTION_EVENTS : logs
  TENANTS ||--|| TENANT_PROFILES : describes
  TENANTS ||--o{ BRANCHES : has
  TENANTS ||--o{ SUPPORT_ACCESS_GRANTS : "grants to platform staff"
  USERS ||--o| PLATFORM_ADMINS : "may be"
  PLATFORM_ADMINS ||--o{ SUPPORT_ACCESS_GRANTS : "uses"
```

## 2. Identity and access

```mermaid
erDiagram
  USERS ||--o{ MEMBERSHIPS : "belongs to tenants via"
  TENANTS ||--o{ MEMBERSHIPS : has
  USERS ||--o{ SESSIONS : opens
  USERS ||--o{ EMAIL_TOKENS : receives
  MEMBERSHIPS ||--o{ MEMBERSHIP_ROLES : assigned
  ROLES ||--o{ MEMBERSHIP_ROLES : "granted via"
  ROLES ||--o{ ROLE_PERMISSIONS : contains
  PERMISSIONS ||--o{ ROLE_PERMISSIONS : "included in"
  TENANTS ||--o{ ROLES : defines
  TENANTS ||--o{ INVITATIONS : issues
  TENANTS ||--o{ AUDIT_LOGS : records
  MEMBERSHIPS }o--o| EMPLOYEES : "optionally linked to"
```

`USERS`, `SESSIONS`, `EMAIL_TOKENS`, `PERMISSIONS` are global. A user may have memberships in several tenants.

## 3. Organization and HRM

```mermaid
erDiagram
  BRANCHES ||--o{ DEPARTMENTS : contains
  DEPARTMENTS ||--o{ EMPLOYEES : "assigned to"
  DEPARTMENTS }o--o| EMPLOYEES : "headed by"
  DESIGNATIONS ||--o{ EMPLOYEES : "titled as"
  EMPLOYEES }o--o| EMPLOYEES : "reports to"
  EMPLOYEES ||--o{ EMPLOYEE_EMERGENCY_CONTACTS : has
  EMPLOYEES ||--o{ EMPLOYMENT_HISTORY : "changes recorded in"
  EMPLOYEES ||--o{ EMPLOYEE_DOCUMENTS : owns
  FILES ||--o{ EMPLOYEE_DOCUMENTS : stores
  EMPLOYEES ||--o{ LIFECYCLE_CASES : "goes through"
  LEAVE_TYPES ||--o{ LEAVE_POLICIES : "governed by"
  LEAVE_TYPES ||--o{ LEAVE_BALANCES : tracks
  EMPLOYEES ||--o{ LEAVE_BALANCES : holds
  EMPLOYEES ||--o{ LEAVE_REQUESTS : submits
  LEAVE_TYPES ||--o{ LEAVE_REQUESTS : "of type"
  LEAVE_REQUESTS ||--o{ APPROVAL_STEPS : "approved through"
```

## 4. Attendance

```mermaid
erDiagram
  SHIFTS ||--o{ SHIFT_ASSIGNMENTS : "assigned as"
  EMPLOYEES ||--o{ SHIFT_ASSIGNMENTS : works
  SHIFTS ||--o{ SHIFT_ROSTERS : "rostered as"
  EMPLOYEES ||--o{ SHIFT_ROSTERS : scheduled
  EMPLOYEES ||--o{ ATTENDANCE_RECORDS : "has daily"
  ATTENDANCE_RECORDS ||--o{ ATTENDANCE_CORRECTIONS : "corrected by"
  OVERTIME_RULES ||--o{ OVERTIME_ENTRIES : "priced by"
  EMPLOYEES ||--o{ OVERTIME_ENTRIES : earns
  HOLIDAYS }o--o{ ATTENDANCE_RECORDS : "affects status of"
  LEAVE_REQUESTS }o--o{ ATTENDANCE_RECORDS : "marks leave on"
```

## 5. Payroll

```mermaid
erDiagram
  EMPLOYEES ||--o{ SALARY_STRUCTURES : "paid under"
  SALARY_STRUCTURES ||--o{ SALARY_STRUCTURE_LINES : composed_of
  PAY_COMPONENTS ||--o{ SALARY_STRUCTURE_LINES : used_in
  EMPLOYEES ||--o{ RECURRING_ADJUSTMENTS : has
  EMPLOYEES ||--o{ LOANS : borrows
  LOANS ||--o{ LOAN_REPAYMENTS : "repaid by"
  PAYROLL_PERIODS ||--o{ PAYROLL_RUNS : "processed in"
  PAYROLL_RUNS ||--o{ PAYROLL_RUN_ITEMS : "one per employee"
  EMPLOYEES ||--o{ PAYROLL_RUN_ITEMS : "paid in"
  PAYROLL_RUN_ITEMS ||--o{ PAYROLL_RUN_LINES : "broken into"
  PAY_COMPONENTS ||--o{ PAYROLL_RUN_LINES : "typed by"
  PAYROLL_RUN_ITEMS ||--o| PAYSLIPS : produces
  PAYROLL_RUNS ||--o{ PAYMENT_BATCHES : exports
  PAYROLL_RUN_ITEMS ||--o{ LOAN_REPAYMENTS : deducts
  PAYROLL_RUNS ||--o{ OVERTIME_ENTRIES : consumes
  EMPLOYEES ||--o{ PAYROLL_ADJUSTMENTS : "corrected via"
  PAYROLL_PERIODS ||--o{ PAYROLL_ADJUSTMENTS : "applied in"
  STATUTORY_RULE_SETS ||--o{ STATUTORY_RULE_VERSIONS : versioned
  STATUTORY_RULE_VERSIONS ||--o{ STATUTORY_SLABS : "has bands"
  STATUTORY_RULE_VERSIONS ||--o{ PAYROLL_RUN_LINES : "applied by"
```

Run-level `rules_snapshot` and item-level `inputs_snapshot` (JSONB) freeze the rule content and inputs at finalization, so history survives even if rule rows are later archived.

## 6. CRM (Phase 5)

```mermaid
erDiagram
  CUSTOMERS ||--o{ CUSTOMER_CONTACTS : has
  CUSTOMERS ||--o{ CUSTOMER_ADDRESSES : has
  CUSTOMER_CATEGORIES ||--o{ CUSTOMERS : groups
  LEAD_SOURCES ||--o{ LEADS : "originates"
  LEADS }o--o| CUSTOMERS : "converts to"
  PIPELINES ||--o{ PIPELINE_STAGES : has
  PIPELINE_STAGES ||--o{ OPPORTUNITIES : holds
  CUSTOMERS ||--o{ OPPORTUNITIES : "buys via"
  LEADS ||--o{ ACTIVITIES : has
  CUSTOMERS ||--o{ ACTIVITIES : has
  OPPORTUNITIES ||--o{ ACTIVITIES : has
  MEMBERSHIPS ||--o{ ACTIVITIES : "assigned to"
  MEMBERSHIPS ||--o{ LEADS : owns
```

CRM refers to people via `membership_id` (a login), not `employee_id`, so businesses can use CRM without HRM.

## 7. Cross-cutting

```mermaid
erDiagram
  TENANTS ||--o{ AUDIT_LOGS : records
  TENANTS ||--o{ OUTBOX_EVENTS : emits
  TENANTS ||--o{ FILES : stores
  TENANTS ||--o{ NOTIFICATIONS : sends
  MEMBERSHIPS ||--o{ NOTIFICATIONS : receives
```

## 8. Relationship rules worth remembering

1. **Employee ≠ login.** `memberships.employee_id` is optional both ways.
2. **Effective-dated data** (salary structures, leave policies, statutory versions, overtime rules, shift assignments) never overlap per owner; enforced with Postgres exclusion constraints (`btree_gist`).
3. **Composite FKs** `(tenant_id, x_id)` prevent cross-tenant links.
4. **One payroll run item per employee per run**; one *finalized* run per period per payroll group (unique partial index).
5. **Attendance is a daily projection** from check-in events, leave, holidays and shifts; approved corrections write new values and keep the old in `attendance_corrections`.
6. **Payroll reads attendance only when it is locked** (`locked_for_payroll`) for the period, so edits after cutoff require an explicit unlock and are audited.
