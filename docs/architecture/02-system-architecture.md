# 02 · System Architecture

Status: **Draft for review**

## 1. Style

**Modular monolith.** One deployable Next.js application, one PostgreSQL database. Modules are folders with strict import rules, not services. This is the cheapest thing that can scale to hundreds of tenants and can be split later along module lines if ever needed.

```
 Browser (desktop / tablet / mobile)
        │ HTTPS
 ┌──────▼───────────────────────────────────────────────┐
 │  Reverse proxy (Caddy/Nginx): TLS, gzip, rate limit   │
 └──────┬───────────────────────────────────────────────┘
        │
 ┌──────▼──────────────── Next.js app (Node) ────────────┐
 │  UI layer       React Server/Client components         │
 │  Entry layer    Server Actions · Route Handlers        │
 │       │  (parse + validate with Zod, build RequestCtx) │
 │  Service layer  modules/<name>/service  ← all rules    │
 │       │  (authz check + tenant context + transaction)  │
 │  Data layer     modules/<name>/repo  (Drizzle)         │
 └──────┬───────────────────────────────┬────────────────┘
        │                               │
 ┌──────▼──────────┐          ┌─────────▼─────────┐
 │ PostgreSQL 16   │          │ Worker process     │
 │ RLS + app data  │◄─────────┤ pg-boss job queue  │
 │ + job queue     │          │ (same codebase)    │
 └─────────────────┘          └───────────────────┘
        │
 File storage (local disk → S3-compatible later) · SMTP provider
```

Two processes, one repo: `web` (Next.js) and `worker` (cron/queue consumer for reminders, emails, report exports, payroll batch steps). Both use the same service layer.

## 2. Layering rules

1. **UI never touches the database.** It calls Server Actions / route handlers.
2. **Entry layer only**: parse input (Zod), resolve the session into a `RequestContext`, call one service function, map errors. No business logic.
3. **Service layer owns rules**: authorization, validation of business invariants, transactions, audit events, domain events.
4. **Repository layer** is the only code importing Drizzle tables. Every repository function takes a `Tx`/`Db` handle that already carries the tenant context.
5. **Modules talk to each other only through the other module's public `index.ts`** (service interfaces and types), never its tables or repos. Enforced by lint rule (`eslint-plugin-boundaries` or `dependency-cruiser`) in CI.
6. **Cross-module reactions** (e.g. "leave approved → attendance shows leave") use an in-process **domain event bus** that persists an outbox row in the same transaction, so nothing is lost if the process dies.

## 3. RequestContext

Built once per request; passed to every service call.

```ts
type RequestContext = {
  userId: string
  tenantId: string          // from session's active membership, never from client input
  membershipId: string
  permissions: Set<string>  // resolved, with data scopes
  scopes: Record<string, 'own' | 'department' | 'branch' | 'all'>
  employeeId?: string       // if user is linked to an employee
  requestId: string
  ip: string
}
```

`tenantId` is **never** read from URL, body or headers supplied by the client. The URL may carry a tenant slug for UX, but it is only compared with the session's active membership; mismatch = 403.

## 4. Tenant-safe database access (summary; detail in 03)

- Every tenant table has `tenant_id NOT NULL` and a Postgres **RLS policy**.
- The app connects as a non-owner, non-superuser role `bizos_app`.
- Each request that touches tenant data runs inside a transaction that begins with `SELECT set_config('app.tenant_id', $1, true)`. Policies compare `tenant_id = current_setting('app.tenant_id')::uuid`. If unset, the policy yields **zero rows**.
- A single helper `withTenant(ctx, fn)` is the only way repositories get a handle. Raw `db` is not exported from the data layer.
- Migrations run as a separate owner role `bizos_migrator`.

## 5. Cross-cutting services (module `core`/`platform`)

| Concern | Choice | Why |
|---|---|---|
| Validation | Zod, shared by client forms and server | Single source of truth; server always re-validates |
| Money | `numeric(14,2)` in DB; `decimal.js` in code; never `number` | Payroll accuracy |
| Dates | `date` for calendar days, `timestamptz` UTC for instants; tenant time zone default Asia/Colombo | Avoids payroll off-by-one bugs |
| Audit | `audit_logs` append-only table, written in the same transaction as the change | Cannot drift from reality |
| Jobs | `pg-boss` on the same PostgreSQL | No Redis to run or pay for |
| Email | `Mailer` interface → SMTP (nodemailer); templates as React Email or plain HTML files; per-tenant monthly cap | Swap provider without code change |
| PDF | `pdfmake` (pure Node, no headless browser) for payslips and reports | Low RAM use |
| Excel | `exceljs` streaming writer | Large exports without memory spikes |
| Files | `FileStorage` interface (`put/get/delete/signedUrl`) | Local disk now, S3 later |
| Rate limiting | In-memory token bucket per IP/user for MVP, table-backed for login lockouts; proxy-level limits as backstop | No Redis |
| Config | Env vars validated at boot with Zod | Fail fast |
| i18n | Message catalogs from day 1, English only at launch | Avoid retrofit |

## 6. Frontend

- Next.js App Router, TypeScript strict, Tailwind, shadcn/ui, lucide-react, light/dark theme with green accent tokens.
- **Server-side tables**: pagination, sorting, filtering run in SQL; client sends only the query state.
- Navigation items are computed on the server from (activated modules ∩ user permissions).
- Forms: react-hook-form + Zod resolver; server errors mapped back to fields.
- Mobile-first for the employee portal pages.

## 7. Request lifecycle (example: approve leave)

1. Server Action `approveLeave(input)` → Zod parse.
2. `getRequestContext()` → validates session cookie, loads membership, tenant status, subscription, module flags, permissions.
3. `leaveService.approve(ctx, input)`:
   1. `assertModule(ctx, 'hrm')`; `assertPermission(ctx, 'hrm.leave.approve')`
   2. `withTenant(ctx, tx => …)`: load request (RLS-filtered), check scope (is the applicant in my department?), check state machine, check balance, update, write audit row, write outbox event.
4. Commit. Worker consumes outbox event → attendance projection + notification email.

## 8. Payroll processing design (summary; detail in module spec at Phase 4)

- A payroll run is a **state machine**: `draft → calculated → submitted → approved → finalized (locked)`; `calculated` may be re-run any number of times; `finalized` is immutable and enforced both in service and by a DB trigger that rejects UPDATE/DELETE on finalized run rows.
- Calculation is a **pure function**: `(employee snapshot, salary structure, attendance inputs, adjustments, rule set versions) → lines`. Same inputs always give the same output; easy to unit test with golden cases.
- On finalize, the run stores **snapshots**: the rule versions used (JSONB), the inputs, and each result line. Payslips render from snapshots, never from live data.
- Whole run executes in one transaction per employee batch with a run-level lock; the run is idempotent and resumable.

## 9. Deployment (initial)

| Item | Choice |
|---|---|
| Host | One VPS (≈4 vCPU / 8 GB), Linux |
| Runtime | Docker Compose: `proxy`, `web`, `worker`, `postgres` |
| Database | PostgreSQL 16 in container with volume, or managed small instance if budget allows |
| Backups | Nightly `pg_dump` + WAL archive to off-site object storage; monthly restore drill |
| Environments | local, staging (same compose, separate DB), production |
| CI | Lint, typecheck, unit + integration tests (with real Postgres), dependency-boundary check, migration check |
| Scale path | Bigger VPS → separate DB host → read replica for reports → extract worker. No change to code structure |

## 10. Capacity sanity check

100 tenants × 50 employees = 5,000 employees. Monthly payroll = 5,000 payslip calculations. Trivial for one Postgres instance. Dominant costs will be email and backups, not compute.
