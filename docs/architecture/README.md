# BizOS Architecture Documents

**One Platform. Every Business.**

Status: **Draft for owner review.** No application code exists yet; none will be written until these are approved.

| # | Document | Answers |
|---|---|---|
| 01 | [Requirements analysis](01-requirements-analysis.md) | Who are the users, what's missing from the brief, non-goals |
| 02 | [System architecture](02-system-architecture.md) | How the app is built and deployed |
| 03 | [Multi-tenant database](03-multi-tenant-database.md) | Tenancy, RLS, full table catalogue, statutory rule model |
| 04 | [Entity relationship model](04-entity-relationship-model.md) | Mermaid ER diagrams by domain |
| 05 | [Auth & authorization](05-auth-and-authorization.md) | Sessions, permissions, scopes, role matrix, support access |
| 06 | [Module dependencies](06-module-dependencies.md) | What depends on what; plan gating |
| 07 | [Folder structure](07-folder-structure.md) | Repo layout and conventions |
| 08 | [Risk register](08-risk-register.md) | Security and payroll risks with mitigations |
| 09 | [Development plan](09-development-plan.md) | Phases, gates, realistic timeline |
| 10 | [Decision log](10-decision-log.md) | Every key choice, alternatives, open questions |

## Assumptions made without your input (please confirm or correct)

1. No pilot customer or payroll/statutory expert yet; statutory values ship as **unverified templates**.
2. One VPS (~4 vCPU / 8 GB), Docker Compose, single region.
3. English-only UI at launch; LKR only; Asia/Colombo time zone.
4. Drizzle (not Prisma), own session-based auth (not Auth.js), pg-boss (no Redis).
5. External Accountant added as a read-only business role.
6. Pilot onboarding is admin-created; self-serve signup arrives in Phase 7.

## Suggested review order

Read **10 → 08 → 03 → 05 → 09** first. Those hold the decisions that are costliest to change later.

## Documents still to come (per the brief)

PRD, SRS, API documentation, per-module specifications, testing documentation and deployment documentation. They get written as each phase approaches, so they reflect real decisions instead of guesses.
