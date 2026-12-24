# 01 · Requirements Analysis

Status: **Draft for review** · Product: BizOS (Business Operating System)

## 1. Product in one paragraph

BizOS is a multi-tenant SaaS for Sri Lankan SMEs that unifies HRM, Attendance, Payroll, Employee Self-Service and (later) CRM in one modular application. Each business gets an isolated workspace and activates the modules its subscription allows. It must run cheaply on one modest server, with no mandatory AI or costly third-party services.

**Commercial MVP = Core + HRM + Attendance + Payroll.** CRM and Self-Service plug in afterwards without architectural change.

## 2. Users

### 2.1 Platform side (BizOS team)

| Role | Purpose | Default access to tenant private data |
|---|---|---|
| Super Admin | Product owner; manages platform admins, plans, settings | None |
| Platform Administrator | Onboards/suspends tenants, assigns plans | None |
| Support Administrator | Helps customers | None, unless the tenant grants time-limited, audited support access |

### 2.2 Customer side (staff of subscribing businesses)

| Role | Typical person | Main jobs |
|---|---|---|
| Business Owner | Buyer, often the founder | Workspace, modules, users, roles; reads dashboards and cost reports |
| Business Administrator | Office manager | User/role admin, settings |
| HR Manager / HR Officer | HR staff | Employees, leave, lifecycle |
| Payroll Officer | Accounts clerk | Prepares payroll runs |
| Payroll Manager | Finance lead | Reviews and approves payroll; cannot approve a run they prepared (see 05) |
| Sales Manager / Sales Representative | Sales staff | CRM (Phase 5) |
| Department Manager | Team lead | Approves leave/attendance/overtime for own department |
| External Accountant *(added)* | Outsourced accountant/auditor | Read-only payroll and statutory reports |

### 2.3 Employees

Largest group by headcount. Use the self-service portal, mostly **on mobile**: payslips, leave, attendance, profile. Must see only their own data.

### 2.4 Design consequence: combined roles

In a 10-person company, one person is Owner + HR + Payroll. Therefore:
- A user holds **multiple roles** in one tenant.
- The tenant setup wizard offers a "small business" preset that assigns all business roles to the owner.
- Segregation of duties (preparer ≠ approver) is **enforced by default but configurable** per tenant, with the setting audited. A one-person company would otherwise be blocked from running payroll.

## 3. Functional scope by phase

Taken from the project brief; unchanged except where Section 4 adds items.

| Phase | Scope |
|---|---|
| 1 Foundation | Project, DB, auth, multi-tenancy, registration, workspace, users, RBAC, dashboard |
| 2 HRM | Employees, departments, designations, lifecycle, leave |
| 3 Attendance | Attendance, shifts, overtime, reports |
| 4 Payroll | Salary structures, earnings/deductions, statutory rules, runs, approvals, payslips, reports |
| 5 CRM | Customers, leads, pipeline, follow-ups, reports |
| 6 Self-Service | Employee portal |
| 7 Commercial release | Plans, onboarding, platform admin, deployment, backups, monitoring, docs |

## 4. Gaps found in the brief (proposed additions)

| # | Gap | Proposal | Phase |
|---|---|---|---|
| G1 | No email provider although verification/reset need email | SMTP via a low-cost provider; abstraction `Mailer`; usage caps per tenant | 1 |
| G2 | No file storage design (employee documents, photos, logos) | `FileStorage` interface; local disk first, S3-compatible later; AV/size/type checks; tenant-prefixed paths | 2 |
| G3 | Personal data law (Personal Data Protection Act, No. 9 of 2022) | Data inventory, consent/notice text, retention settings, export and erasure workflow. **Legal review needed.** | 1–7 |
| G4 | Salary payment output | Bank transfer file export (CSV; bank-specific formats added per demand) | 4 |
| G5 | Localization | LKR, Asia/Colombo time zone, date formats; English first, i18n-ready for Sinhala/Tamil | 1 |
| G6 | Leave rules | Leave types/entitlements configurable per tenant, with a Sri Lankan template (to be verified) | 2 |
| G7 | Public holidays, poya days, weekly off days | Per-tenant holiday calendar with a Sri Lankan seed | 3 |
| G8 | Payroll corrections after finalization | Never edit; use **adjustment entries** in a later run, or reversal + re-run with audit trail | 4 |
| G9 | Data export / offboarding | Tenant can export all its data; retention window after cancellation | 7 |
| G10 | Branches | `branches` table present from Phase 1 (nullable on records) so Enterprise plan is not a migration later | 1 |
| G11 | Employee ≠ user | An employee may have no login; a login may have no employee record. Link is optional | 1–2 |
| G12 | Mid-month joiners/leavers, salary changes | Proration rules configurable (calendar days / working days / 30-day basis) | 4 |
| G13 | Multi-tenant users | `users` global identity + `memberships` per tenant; tenant switcher | 1 |
| G14 | Observability on a budget | Structured logs, health endpoint, error log table, uptime ping | 7 |
| G15 | Backup & restore drills | Nightly `pg_dump` + WAL archiving if possible; restore tested before launch | 7 |
| G16 | Statutory forms | EPF/ETF returns and APIT filings are authority-specific; start with data-ready reports, add official formats after verification | 4+ |
| G17 | Attendance capture methods | MVP: web check-in/out + manual entry + CSV import. Biometric/device integration out of scope | 3 |
| G18 | Payslip delivery | Download in portal; optional email with secure link, not attachment | 4–6 |

## 5. Non-goals (MVP)

- AI features, chatbots, or any paid AI API.
- Online payment gateway (architecture ready, not implemented).
- Biometric device integration, geofencing, native mobile apps.
- Accounting/GL, inventory, invoicing.
- Separate database/server per tenant; microservices; Kubernetes.
- Filing statutory returns electronically with authorities.

## 6. Anti-goals (would mean failure even if it "works")

- A tenant can see another tenant's data, even once.
- A finalized payslip changes silently.
- A statutory rate is hardcoded and goes stale unnoticed.
- Monthly infrastructure cost grows faster than revenue.
- A small business cannot finish setup without a consultant.

## 7. Open questions for the owner

1. Is there a pilot customer? Who can verify Sri Lankan payroll/statutory rules? *(Unanswered; documents assume **no verified expert yet**, so every statutory value ships as clearly labeled, unverified seed data.)*
2. Target hosting budget (assumed: one VPS, roughly 4 vCPU / 8 GB RAM).
3. Languages at launch (assumed: English only).
4. Is a tenant allowed to have employees paid in more than one currency? (assumed: no, LKR only.)
