# 08 · Security & Payroll Risk Register

Status: **Draft for review** · L = likelihood, I = impact (H/M/L). Owner is the role that must act.

## A. Security and tenancy

| ID | Risk | L | I | Mitigation | Verified by |
|---|---|---|---|---|---|
| S1 | A query forgets the tenant filter and leaks cross-tenant data | M | H | Postgres RLS + FORCE RLS; app role without BYPASSRLS; only `withTenant` handles; composite FKs | CI test: every tenant table has RLS; cross-tenant integration matrix |
| S2 | Tenant context leaks across pooled connections | M | H | `set_config(..., true)` inside a transaction only; never session-level; context reset test | Integration test with pool size 1 |
| S3 | IDOR: guessing record IDs inside a tenant (employee sees colleague's payslip) | H | H | Scope filters in queries; 404 for out-of-scope; UUIDs; per-resource tests | Permission/scope test suite |
| S4 | Platform staff browse private payroll data | M | H | No default access; support grants, time-limited, masked fields, audited | Grant flow tests; audit review |
| S5 | Credential stuffing / brute force | H | M | Throttling, lockout, generic errors, breached/common password check, MFA for sensitive roles | Automated tests; monitoring of failed-login rate |
| S6 | Session theft | M | H | HttpOnly/Secure cookies, hashed tokens, rotation, revoke-all, short idle timeout | Security review |
| S7 | Injection (SQL/XSS/CSV) | M | H | Parameterized queries only (Drizzle), Zod validation, React escaping, CSP, escape `=,+,-,@` prefixes in CSV/Excel exports | Lint ban on raw SQL strings; export tests |
| S8 | Malicious file uploads | M | M | Type allowlist by magic bytes, size cap, random storage names, served as attachment from authorization route, never executed, optional ClamAV later | Upload tests |
| S9 | Secrets in repo/logs | M | H | `.env` not committed, Zod env check, log redaction, secret scanning in CI | CI scan |
| S10 | Vulnerable dependencies | M | M | Minimal deps, lockfile, `npm audit` + Dependabot, pin versions | CI |
| S11 | Email abuse (reset/invite spam, cost) | M | M | Per-tenant and per-IP caps, queue throttling | Rate-limit tests |
| S12 | Personal data law non-compliance (PDPA) | M | H | Data inventory, privacy notice, retention, export/erase workflow, DPA terms with customers (tenants are controllers, BizOS processor) | **Legal review before launch** |
| S13 | Backups unencrypted or untested | M | H | Encrypted off-site; restore drill each month; documented RTO/RPO | Drill records |
| S14 | Insider threat (developer or admin DB access) | L | H | Field-level encryption for NIC/bank; no prod DB access from laptops; audit of admin actions | Access review |
| S15 | Denial of service on modest server | M | M | Proxy rate limits, pagination caps, export queue with limits, timeouts | Load test |
| S16 | Pending-registration takeover: re-registering an email whose account is still unverified replaces its password hash (victim can re-register the same way) | M | M | **Accepted (Phase 1 ruling).** Verified accounts are never modified; old verify tokens and sessions are invalidated; 5/h/email and 10/h/IP throttles. Revisit with CAPTCHA or email-first verification before public launch | Registration tests |
| S17 | Per-process authorization cache: a role/module change on one instance is seen by others only after the 60 s TTL; FIFO eviction | L | M | **Accepted.** Single Node server in Phase 1; membership/tenant status and sessions are read fresh every request; replace with shared invalidation (or drop the cache) before scaling out | Cache tests |
| S18 | Detached mail is not durable (crash or serverless freeze drops verify/reset/invite mail) | M | L | **Accepted.** Single long-lived server; users can re-request. Move to the outbox/queue in a later phase | Mail failure tests |
| S19 | `bizos_app` retains INSERT on `platform_admins` (needed for first-admin creation); compromised app connection could add a platform admin | L | H | UPDATE/DELETE/TRUNCATE revoked; platform actions audited; later: run the creation CLI as the migrator and revoke INSERT | Grants checked in integration tests |
| S20 | Owner-touch rule protects only the literal Owner role: `core.user.manage` holders can disable other non-Owner admins | L | M | **Accepted.** Subset rule on grants, no self role change, last Owner protected, all changes audited; consider role ranks later | Role-boundary tests |
| S21 | Plan limits read the latest subscription without checking its status (`findCurrentPlan`) | L | L | Status gating at request level (`SUBSCRIPTION_INACTIVE`); revisit with the Phase 7 subscription lifecycle | Context tests |
| S22 | Uploaded files live on local disk (`FILE_STORAGE_DIR`): a lost or non-persistent directory loses every document and photo, and a database restore does not bring them back | M | H | Operator must set an **absolute, persistent** path, back it up together with the database, and restore both in the drill (S13). Object storage behind the same `FileStorage` interface is the upgrade path | Restore drill includes the files directory |
| S23 | Uploads are not scanned for malware (no antivirus in Phase 2); a malicious PDF could be downloaded by HR staff | M | M | **Accepted (Phase 2A).** Magic-byte allowlist (PDF/PNG/JPEG/WebP), size caps, random keys, served only as `attachment` with `nosniff` and `no-store`; optional ClamAV later (S8) | Upload tests (`files`, `hrm-documents`) |
| S24 | An exited employee's login is not disabled automatically (ruling P4), so a leaver can keep signing in until an admin disables the membership | M | M | **Accepted (Phase 2A).** Exit screen warns and links to Users; `EmployeeExited` carries `membershipId` for a later consumer; scoped permissions limit what a leaver sees; revisit in Phase 6/7 | Lifecycle tests; manual HR checklist |
| S25 | Role and scope changes (new HRM grants, department-head changes) reach other app instances only after the 60 s context-cache TTL, and the backfill script cannot invalidate another process's cache | L | L | **Accepted.** Single Node server; TTL is short; restart after `db:backfill-roles` for immediate effect (extends S17) | Context-enricher tests |
| S26 | Imported employee data quality: a CSV is trusted input from HR (wrong departments, dates, duplicates of people entered by hand); email uniqueness is enforced on import and on manual create/update | M | L | Preview step shows every problem per row, all-or-nothing commit, duplicate checks on employee number, NIC and email, audit row per import | Import tests |
| S27 | **ALL-scope grants survive an exit (P4).** Exit removes only department/branch scope; a leaver whose roles carry `all`-scope grants (e.g. an exited `hr_officer` or `payroll_manager`, who can read every employee including sensitive data) keeps that access until an admin disables the login in Users. Exit reasons and notes are shown only to `hrm.lifecycle.read` holders | M | H | **Accepted at plan level (P4), decision escalated to the owner.** The exit confirm panel states that the login stays enabled with its current permissions until disabled in Users; `EmployeeExited` carries `membershipId` so a later consumer can suspend the login automatically. Options: suspend the login at exit, or require a keep-login confirmation | Lifecycle tests; manual leaver checklist |

## B. Payroll correctness and integrity

| ID | Risk | L | I | Mitigation | Verified by |
|---|---|---|---|---|---|
| P1 | **Wrong statutory values (EPF/ETF/APIT) shipped or stale** | H | H | Rules are data with effective dates; templates labeled *unverified* until a qualified person verifies; "last verified on" visible to users; reminder job when budget/tax changes are expected; tenants confirm rule set before first run | Verification sign-off recorded in `statutory_rule_sets`; golden tests from official examples |
| P2 | Floating-point errors | M | H | `numeric` in DB, `decimal.js` in code, explicit rounding mode per rule, rounding at defined points only | Property tests; golden cases |
| P3 | Finalized payroll modified silently | L | H | State machine, DB triggers blocking update/delete, snapshots, checksum on finalize, audit | Trigger tests; checksum verification job |
| P4 | Recalculation after rule/salary change alters history | M | H | Past runs read only from snapshots; effective-dated salary/rules; new versions instead of edits | Test: change rule, past payslip unchanged |
| P5 | Corrections handled by hacks | M | M | Adjustment entries applied in next run, or formal reverse-and-rerun with audit | Workflow tests |
| P6 | Payroll fraud (ghost employee, inflated salary, self-approval) | M | H | Segregation of duties, change history on salary, approval step, finalization re-auth, variance report vs previous month, audit | SoD tests; variance report |
| P7 | Attendance edits after cutoff change pay | M | M | Period lock; unlock requires permission + audit | Lock tests |
| P8 | Mid-month join/leave/salary-change proration errors | H | M | Explicit proration method setting; test fixtures for each case | Golden tests |
| P9 | Overlapping/gap salary structures | M | M | Exclusion constraints on effective ranges | DB tests |
| P10 | Loan/advance balance drift | M | M | Repayments recorded as rows linked to run items; balance derived and reconciled | Reconciliation test |
| P11 | Concurrent runs for same period | M | H | Unique partial index; advisory lock during calculate/finalize | Concurrency test |
| P12 | Payslip PDF differs from stored numbers | L | H | Render only from stored run lines; reference number and checksum on payslip | Snapshot tests |
| P13 | Bank payment file errors cause wrong transfers | M | H | Preview + totals check, per-bank format tests, approval before export, file hash stored | Format tests |
| P14 | Disputed numbers with no explanation | M | M | Calculation trace stored per line (inputs, rule version, rate) and viewable | UX review |

## C. Product and business

| ID | Risk | L | I | Mitigation |
|---|---|---|---|---|
| B1 | Scope too large for one developer | H | H | MVP = Core+HRM+Attendance+Payroll; strict phase gates; defer CRM/self-service polish |
| B2 | Payroll liability: customers rely on wrong calculations | M | H | Clear terms; verification workflow; "review before finalize" UX; professional sign-off on rules |
| B3 | Infra cost creeping | M | M | Single VPS, no Redis/Kubernetes, email caps, usage metrics per tenant |
| B4 | Single point of failure (one server) | M | M | Backups, documented restore, uptime monitoring; HA only when revenue justifies |
| B5 | Plan limits bypassed | M | L | Limits enforced in services, not UI |
| B6 | Key-person risk (solo maintainer) | M | M | Documentation as definition of done; simple stack |
| B7 | Customer data lock-in disputes | L | M | Self-service export; documented retention |

## C2. Phase 1 deferred hardening

Tracked in `docs/modules/core.md` section 11: definer policies to a NOLOGIN role (required before any view or third SECURITY DEFINER function), `bizos_app` INSERT on `platform_admins`, unaudited platform admin creation, `USER_NOT_INVITABLE` account disclosure, staff session lengths, money as `number` (switch to decimal before payroll), unpruned `rate_limits`/`sessions`.

## D. Top five to address first

1. S1/S2 tenant isolation proven by tests **before** any HR table exists.
2. P1 statutory data model + verification workflow **before** payroll UI.
3. P3/P4 snapshot and immutability design **before** payroll calculation code.
4. S3/S4 scope and support-access model **before** employee data screens.
5. S12 legal review of PDPA obligations **before** onboarding any real customer.
