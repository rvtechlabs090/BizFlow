# 07 · Project Folder Structure

Status: **Draft for review** · Single repo, single Next.js app, two entry points (web + worker). No monorepo tooling initially.

```
bizos/
├─ docs/
│  ├─ architecture/            # these documents
│  ├─ prd/  srs/  api/  testing/  deployment/   # added as the project evolves
│  └─ decisions/               # ADR files (mirrors 10-decision-log)
├─ drizzle/                    # generated SQL migrations (module-prefixed)
├─ scripts/                    # seed, rls-check, backup, restore-test
├─ src/
│  ├─ app/                     # Next.js App Router: routing + thin UI only
│  │  ├─ (marketing)/          # public landing, pricing, signup
│  │  ├─ (auth)/               # login, register, verify, reset, accept-invite
│  │  ├─ (app)/                # authenticated tenant app
│  │  │  ├─ layout.tsx         # sidebar/topbar built from modules ∩ permissions
│  │  │  ├─ dashboard/
│  │  │  ├─ employees/  departments/  designations/  leave/
│  │  │  ├─ attendance/  shifts/  overtime/
│  │  │  ├─ payroll/  (runs, components, statutory, payslips)
│  │  │  ├─ crm/                # later
│  │  │  ├─ reports/
│  │  │  ├─ me/                 # employee self-service
│  │  │  └─ settings/           # business, users, roles, modules, audit
│  │  ├─ (platform)/           # BizOS admin portal; separate auth + layout
│  │  └─ api/                  # route handlers: files, exports, health, webhooks
│  │
│  ├─ modules/                 # ALL business logic lives here
│  │  ├─ core/
│  │  │  ├─ index.ts           # public API (only import point for others)
│  │  │  ├─ auth/              # passwords, sessions, tokens, login throttling
│  │  │  ├─ tenancy/           # tenants, memberships, withTenant, context
│  │  │  ├─ authz/             # permissions, scopes, assert* helpers
│  │  │  ├─ audit/  events/  files/  notifications/  settings/
│  │  │  └─ db/                # schema fragments, rls helpers (internal)
│  │  ├─ hrm/
│  │  │  ├─ index.ts
│  │  │  ├─ schema.ts          # Drizzle tables for this module
│  │  │  ├─ repo/              # queries (only place using tables)
│  │  │  ├─ service/           # business rules, authz, transactions
│  │  │  ├─ validation/        # Zod schemas (shared with forms)
│  │  │  ├─ events.ts          # published/consumed events
│  │  │  ├─ reporting/         # query functions for reports module
│  │  │  └─ __tests__/
│  │  ├─ attendance/           # same internal shape
│  │  ├─ payroll/
│  │  │  ├─ ...                # same shape, plus:
│  │  │  ├─ engine/            # PURE calculation functions, no DB, golden-tested
│  │  │  ├─ statutory/         # rule evaluation (flat/slab/table), rounding
│  │  │  └─ pdf/               # payslip templates
│  │  ├─ crm/
│  │  ├─ reports/              # exports (pdf/xlsx), report registry
│  │  └─ platform/             # plans, subscriptions, admin ops, support grants
│  │
│  ├─ components/
│  │  ├─ ui/                   # shadcn/ui primitives
│  │  ├─ data-table/           # server-driven table, filters, pagination
│  │  ├─ forms/  charts/  layout/  feedback/ (empty/loading/error/confirm)
│  │  └─ domain/               # employee-picker, department-select, etc.
│  ├─ lib/                     # env, logger, errors, result types, money, dates, ids
│  ├─ jobs/                    # job definitions registered with pg-boss
│  ├─ worker.ts                # worker entry point
│  ├─ i18n/                    # message catalogs (en first)
│  └─ styles/                  # Tailwind layers, theme tokens (light/dark, green accent)
│
├─ tests/
│  ├─ integration/             # real Postgres; cross-tenant & permission matrices
│  ├─ e2e/                     # Playwright critical flows
│  └─ fixtures/                # payroll golden cases, seed tenants
├─ docker/  (Dockerfile, compose.yml, caddy/nginx config)
├─ .github/workflows/          # CI
├─ drizzle.config.ts  dependency-cruiser.cjs  eslint.config.mjs
├─ next.config.ts  tailwind.config.ts  tsconfig.json  package.json
└─ .env.example
```

## Conventions

- Files: `kebab-case.ts`; React components `PascalCase.tsx`; types `PascalCase`; DB `snake_case`.
- A page file in `src/app` does three things only: get context, call a service function, render. If it has an `if` about business rules, the rule belongs in `service/`.
- Services return plain typed objects or throw typed errors (`NotFoundError`, `ForbiddenError`, `ValidationError`, `ConflictError`); entry layer maps them to responses.
- `engine/` code never imports Drizzle, Next, or the clock; time and rules are passed in as arguments.
- Tests live beside code for units (`__tests__`), and under `tests/` for cross-module integration/e2e.
- Each module README lists its tables, permissions, events and public API (kept current as part of "definition of done").
