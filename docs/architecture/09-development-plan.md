# 09 · Phased Development Plan

Status: **Draft for review** · Estimates assume **one full-time developer using AI assistance** and are deliberately padded. Halve the calendar time with two developers only where noted. Treat them as planning ranges, not promises.

## 0. Working agreements

- Each phase ends with a **gate**: tests green, docs updated, demo to owner, migrations clean on a fresh DB, no known tenant-isolation or authorization gaps.
- No phase starts until the previous gate passes.
- Each feature ships as: schema → repo → service (with authz + audit + tests) → UI → docs.
- Definition of done includes the module README and permission list being up to date.

## Phase 0 · Review & decisions (this step)
Deliverables: documents 01-10 approved; open questions answered; payroll verification path agreed.
Duration: ~1 week of review.

## Phase 1 · Foundation — ~4–5 weeks
| Week | Work |
|---|---|
| 1 | Repo, TypeScript/Next/Tailwind/shadcn, lint + boundary rules, Docker Compose, CI, env validation, logging, Postgres roles, Drizzle setup |
| 2 | Core schema; `withTenant`; RLS policies + the automated RLS check; cross-tenant test harness |
| 3 | Auth: register, verify email, login, sessions, reset, throttling; `Mailer`; business registration creates tenant + owner + default roles |
| 4 | Roles/permissions/scopes engine; user invitations; tenant settings; module & plan gating (seeded plans); audit log; app shell (sidebar from modules ∩ permissions, theme switch) |
| 5 | Basic dashboard, branches, platform seed admin (minimal), hardening, docs |

**Gate:** tenant isolation proven (S1, S2); permission matrix tests pass; sessions revocable; a fresh clone runs end to end with one command.

### Phase 1 status: **Done** (2026-12-25)

Delivered (see `docs/modules/core.md` for the reference): repo, CI, lint and module-boundary (`depcheck`) rules, Docker Compose (Postgres 16 + Mailpit), env validation (also at boot via `src/instrumentation.ts`), structured logging with redaction, `bizos_app`/`bizos_migrator` roles; core schema with RLS + FORCE RLS on every tenant table, `withTenant`, an automated RLS coverage check (`findRlsProblems`, `npm run db:rls-check`) and a cross-tenant isolation test harness; auth (register, verify, login, sessions, reset, throttling, lockout, `Mailer`); tenant provisioning (tenant + owner + 11 role templates + Starter plan); permission catalog, scopes engine, request-context cache; invitations, members and roles with escalation guards; business settings, modules and branches; audit log with redaction and a viewer; app shell, dashboard; platform module (admin bootstrap CLI, tenant list, audited suspend/reactivate).

Gate result: tenant isolation (S1, S2) proven by integration tests and CI; permission matrix tests pass; sessions revocable; setup is `cp .env.example .env`, `npm run db:up`, `npm ci`, `npm run db:migrate`, `npm run seed`, `npm run dev`; a test asserts `.env.example` validates against the env schema and that documented npm scripts exist.

Deviations and rulings (full ledger in the SDD notes):

| Ruling | Decision |
|---|---|
| R1 | Platform events go to a separate global insert-only `platform_audit_logs`; `audit_logs.tenant_id` is NOT NULL (no RLS carve-out) |
| R2 | Login lists memberships via SECURITY DEFINER `list_user_memberships` (no weakening of RLS); a second definer, `platform_tenant_stats`, serves the platform tenant list |
| R3 | `sessions.kind` (`tenant`/`platform`) keeps one session mechanism; separate cookie names |
| R4 | `setTenantContext` exported for atomic provisioning |
| R5 | `email_tokens.purpose` is only `verify`/`reset`; invitations use `invitations.token_hash` |
| R6 | Invitation token is `<tenantId>.<secret>`; tenant id only selects the RLS partition |
| R7 | The unlocked `updateTenantStatus` was replaced by `changeTenantStatusAudited` (lock, transition guard, audit in one transaction) and is no longer exported |
| R8 | `/onboarding` + `createBusiness` close the register-to-workspace path |
| R9 | RLS migrations are journaled custom migrations; coverage test enforces `enableTenantRls` for new tenant tables |
| R10-R12 | Constraint tests use the migrator handle; FORCE RLS binds the owner too (fixtures set context); audit tables have no `updated_at` |
| R13 | Common-password list is a hand-curated embedded list, not a downloaded 10 000-entry file (supply-chain risk); upgrade path in Phase 7 |

Also: proxy at `src/proxy.ts` (Next 16 replacement for middleware) with a nonce CSP; account throttle 20/15 min (above the lock threshold of 10); known limitations are listed in `docs/modules/core.md` section 11 and in the risk register (S16-S21).

## Phase 2 · HRM — ~5–6 weeks
Split into **2A (organisation and people)** and **2B (leave and reporting)**.

### 2A · Organisation and people: **Implemented; final gate pending**
Employee CRUD with IDs and history; departments; designations; documents & photos via `FileStorage` (local disk); lifecycle cases (onboarding, probation confirmation, resignation, termination, exit); employee-to-login link and invite; employee import (CSV) because migrating from spreadsheets is the first thing customers need; scope-aware access (department manager) through core's context-enricher registry. Reference: `docs/modules/hrm.md`; core additions in `docs/modules/core.md` (sections 3, 4, 12). Existing tenants get the new role grants with `npm run db:backfill-roles`.

Gate result: department-manager scope proven by `tests/integration/hrm-scope.test.ts` and the e2e `tests/e2e/hr-flow.spec.ts`; no cross-tenant read of any HRM table (tenant-isolation harness extended); the final gate (lint, typecheck, depcheck, unit, integration, build, RLS check, e2e) is pending.

Rulings P1-P8 (HRM tables in the hrm module with hand-written core FKs; enrichers instead of core querying hrm; one login per employee and no self-link change; exit does not disable the login; rehire is a new record; import is atomic; PDF/image documents only; no hard delete) are recorded in `docs/modules/hrm.md` section 12.

### 2B · Leave and reporting: **Pending**
Leave types/policies/balances/requests/approvals; holidays; HR reports; the outbox/event consumer for `EmployeeJoined`/`EmployeeExited`; PDPA data inventory drafted.

**Gate:** HR flows demoed end to end; scope tests (department manager); PDPA data inventory drafted.

## Phase 3 · Attendance — ~4 weeks
Shifts and assignments/rosters; web check-in/out; manual entry and CSV import; late/early/absent derivation; corrections with approval; overtime rules and approvals; period lock; attendance reports.

**Gate:** day/month attendance matches hand-computed fixtures; leave and holiday projections right; lock/unlock audited.

## Phase 4 · Payroll — ~8–10 weeks (largest, riskiest)
| Block | Work |
|---|---|
| 4a (2 wk) | Pay components, salary structures (effective-dated), recurring adjustments, loans/advances |
| 4b (2 wk) | Statutory rule engine: versions, slabs, thresholds, rounding, verification workflow, templates (unverified); golden tests |
| 4c (2–3 wk) | Calculation engine (pure), proration, attendance/OT inputs, no-pay, run state machine, snapshots, immutability triggers |
| 4d (1–2 wk) | Review UI with calculation trace, variance report, submit/approve/finalize with SoD and re-auth |
| 4e (1–2 wk) | Payslip PDFs, publish to employees, payment file, payroll reports, Excel/PDF exports |

**Gate (strict):** a qualified person verifies the statutory configuration and signs off golden cases; finalized-run immutability tests pass; parallel-run against the pilot's real payroll for at least one month matches to the cent.

> **Commercial MVP = end of Phase 4.** Estimated total ≈ 22–28 weeks from start, plus hardening.

## Phase 4.5 · Pre-pilot hardening — ~2 weeks
Backups and restore drill, error monitoring, load test with 5k employees, security review (OWASP checklist), PDPA legal review, privacy policy and terms, onboarding wizard for small businesses.

## Phase 5 · CRM — ~5 weeks (parallelizable)
Customers, contacts, addresses, categories; leads and conversion; pipeline kanban; opportunities; follow-ups and reminders (jobs); CRM reports. Uses only `core`.

## Phase 6 · Employee Self-Service — ~3 weeks
Mobile-first portal: profile edits (permitted fields), attendance, leave, payslips, documents. Mostly UI over existing services; main work is scope hardening and responsive design.

## Phase 7 · Commercial release — ~4–5 weeks
Plan management UI, subscription lifecycle (trial, expiry, grace, suspension), invoices/records (manual payment first), platform admin portal and dashboard, support-access flow UI, MFA, system notifications, monitoring and alerts, deployment runbook, user documentation, tenant data export.

## Summary timeline (one developer)

```
Phase 0  ▓                         wk 1
Phase 1  ▓▓▓▓▓                     wk 2–6
Phase 2  ▓▓▓▓▓▓                    wk 7–12
Phase 3  ▓▓▓▓                      wk 13–16
Phase 4  ▓▓▓▓▓▓▓▓▓▓                wk 17–26
4.5      ▓▓                        wk 27–28   ← MVP pilot begins
Phase 5  ▓▓▓▓▓                     wk 29–33
Phase 6  ▓▓▓                       wk 34–36
Phase 7  ▓▓▓▓▓                     wk 37–41   ← commercial release
```

## Cost-conscious infrastructure by stage

| Stage | Infra |
|---|---|
| Dev | Local Docker |
| Pilot | 1 small VPS (+ off-site backup bucket, SMTP free/low tier) |
| First paying customers | Same VPS upgraded, monitoring ping, daily backups |
| Growth | Separate DB host, read replica for reports, bigger worker |

## Main schedule risks

1. Payroll rule verification delays → start finding the expert now (parallel to Phase 1).
2. Underestimated leave/attendance edge cases → keep MVP rules configurable but simple; list unsupported cases explicitly.
3. Scope creep from pilot customer → every request goes through the phase backlog; nothing enters mid-phase.
