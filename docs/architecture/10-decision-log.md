# 10 · Decision Log

Status: **Draft for review.** Each decision is a *proposal* until you approve it. Change any of them and the related documents get updated.

| ID | Decision | Alternatives considered | Why |
|---|---|---|---|
| D-01 | **Modular monolith**, single Next.js app + worker process | Microservices; separate API service | Cheapest to run and maintain; modules keep a clean split path |
| D-02 | **Shared DB, shared schema, `tenant_id` + Postgres RLS** | DB per tenant; schema per tenant | Low cost and simple ops; RLS gives defense in depth. Revisit only for a customer demanding physical isolation |
| D-03 | **Drizzle ORM** | Prisma | Plain SQL-like control, easy `set_config` per transaction, native support for RLS patterns, light runtime. Prisma needs client extensions/workarounds for per-request tenant context |
| D-04 | **Opaque DB-backed sessions**, own auth code (Argon2id) | Auth.js; JWT | Instant revocation, no vendor lock-in, small attack surface, multi-tenant memberships fit naturally |
| D-05 | **Permissions as strings + scopes; roles are bundles; per-tenant editable** | Hardcoded roles | Matches brief; flexible for different SMEs |
| D-06 | **pg-boss** for jobs/queue on PostgreSQL | Redis + BullMQ; cron only | No extra service; transactional enqueueing with outbox |
| D-07 | **Outbox pattern + in-process events** between modules | Direct cross-module calls; message broker | Reliable decoupling without infrastructure |
| D-08 | **`numeric` + decimal.js** for money | Integers in cents; floats | Exact and readable; rates need decimals anyway |
| D-09 | **Statutory rules as versioned data** with `verified` workflow; ship as unverified templates | Hardcode constants | Required by brief; rules change |
| D-10 | **Payroll runs snapshot rules and inputs; finalized runs immutable** (service + DB trigger) | Recompute on demand | Auditability and payslip stability |
| D-11 | **pdfmake** for PDFs; **exceljs** for Excel | Puppeteer/headless Chrome; react-pdf | Lower memory on a modest server; no browser dependency |
| D-12 | **SMTP via `Mailer` interface** | Specific vendor SDK | Swap provider cheaply; the only unavoidable external dependency |
| D-13 | **Local-disk `FileStorage` first, S3-compatible later** | S3 from day one | Cost and simplicity; interface protects the migration |
| D-14 | **Employee and login are separate**; link optional | Employee = user | Many employees never log in; some users (accountant) aren't employees |
| D-15 | **Segregation of duties default on, configurable** | Always on; always off | Fraud control that still works for one-person businesses |
| D-16 | **Support access only via tenant-approved, time-limited, audited grants** | Admin superuser | Satisfies "no automatic access" requirement |
| D-17 | **Added role: External Accountant (read-only)** | Not included | Common in SME practice |
| D-18 | **English first, i18n-ready; LKR only; Asia/Colombo default** | Multilingual launch | Keeps MVP scope small |
| D-19 | **MVP boundary = end of Phase 4 (Core+HRM+Attendance+Payroll)** | Include CRM | Matches brief; CRM independent anyway |
| D-20 | **Hosting: single VPS with Docker Compose**; managed services only if budget allows | PaaS; Kubernetes | Cost; reversible |
| D-21 | **Attendance MVP: web check-in, manual, CSV import**; no biometrics | Device integration | Scope control |
| D-22 | **Tests as gates**: cross-tenant, permission, payroll golden cases, immutability | Ad-hoc testing | Brief rule 18 and risk register |

## Open decisions needing the owner

| ID | Question | Default if no answer |
|---|---|---|
| O-1 | Pilot customer and statutory-rule verifier | None; payroll gate blocks commercial claims until a verifier signs off |
| O-2 | VPS budget and region (data residency preference) | ~4 vCPU / 8 GB, nearest region with reliable latency |
| O-3 | Is signup self-serve (trial) or admin-created in MVP? | Admin-created for pilot; self-serve trial in Phase 7 |
| O-4 | Which banks' payment file formats are needed first? | Generic CSV |
| O-5 | Brand assets (logo, exact green) | Neutral placeholder tokens |
| O-6 | Should BizOS be the data processor under customer-signed terms? Legal text needed | Yes; lawyer to draft |
