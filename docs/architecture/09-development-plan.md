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

## Phase 2 · HRM — ~5–6 weeks
Employee CRUD with IDs and history; departments; designations; documents & photos via `FileStorage`; lifecycle cases (onboarding, probation, confirmation, resignation, termination, exit); leave types/policies/balances/requests/approvals; holidays; HR reports; employee import (CSV) because migrating from spreadsheets is the first thing customers need.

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
