# BizOS

Multi-tenant business operations platform for Sri Lankan SMEs (HR, attendance, payroll, CRM, self-service). Modular monolith: Next.js 16, PostgreSQL 16 with row-level security, Drizzle ORM.

**Status:** Phase 1 (Foundation) complete: tenancy and RLS, auth, roles/permissions, invitations, settings, audit log, app shell, platform admin. See `docs/architecture/09-development-plan.md`.

## Quick start

Prerequisites: Node 24, npm 11, Docker Desktop.

```bash
cp .env.example .env
npm run db:up
npm ci
npm run db:migrate
npm run seed
npm run dev
```

App at <http://localhost:3000>, Mailpit (dev mail inbox) at <http://localhost:8025>.

First platform admin: `npm run platform:create-admin -- --email you@example.com --name "Your Name"` (prints a one-time link).

Checks: `npm run lint`, `npm run typecheck`, `npm run depcheck`, `npm run test`, `npm run test:integration`, `npm run test:e2e` (needs Mailpit via `npm run db:up` and `npx playwright install chromium`), `npm run db:rls-check`, `npm run build`.

## Documentation

- Setup, env vars, production notes: `docs/deployment/local-development.md`
- Core module reference (tables, permissions, API, auth, limitations): `docs/modules/core.md`
- Architecture and plan: `docs/architecture/`
