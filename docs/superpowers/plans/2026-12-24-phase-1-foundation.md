# BizOS Phase 1 (Foundation) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A running multi-tenant BizOS where a business can register, verify its owner's email, log in, invite users, manage roles/permissions, and see a permission- and module-aware app shell with a dashboard, with tenant isolation proven by automated tests.

**Architecture:** Modular monolith (Next.js App Router + service/repo layers under `src/modules/core`). One PostgreSQL 16 database, `tenant_id` on tenant-owned tables, enforced by Row-Level Security through a per-transaction `app.tenant_id` setting. Opaque DB-backed sessions; permissions are strings with data scopes.

**Tech Stack:** Next.js (App Router), React, TypeScript strict, Tailwind, shadcn/ui, lucide-react, Drizzle ORM + drizzle-kit, PostgreSQL 16, Zod, `@node-rs/argon2`, `uuidv7`, nodemailer, Vitest, Playwright, Docker Compose, dependency-cruiser, ESLint. Use the current stable release of each when installing; commit the lockfile.

**Spec:** `docs/architecture/` (README, 02 architecture, 03 database, 05 auth, 06 modules, 07 folders, 08 risks, 09 plan §Phase 1, 10 decisions). Section references below look like `[03 §3]`.

## Global Constraints

- PostgreSQL **16**; ORM **Drizzle**; no Redis, no Prisma, no Auth.js, no AI/paid services. [10 D-02..D-06]
- App DB role `bizos_app`: not owner, no `BYPASSRLS`; migrations run as `bizos_migrator`; every tenant table has `ENABLE` + `FORCE ROW LEVEL SECURITY`. [03 §2-3]
- RLS policy expression: `tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid` for both `USING` and `WITH CHECK`; context set with `set_config('app.tenant_id', $1, true)` (transaction-local only). [03 §3]
- Tenant id comes **only** from the session's active membership, never from client input. Out-of-scope or other-tenant records return 404. [02 §3, 05 §6]
- PKs are UUIDv7 `id`; every table has `created_at`, `updated_at` (`timestamptz`); enums are `text` + `CHECK`; names snake_case; tenant-table indexes lead with `tenant_id`. [03 §4]
- Passwords: Argon2id, minimum 10 characters. Session token: 256-bit random, only its SHA-256 hash stored; cookie name `__Host-bizos_session`, `HttpOnly; Secure; SameSite=Lax; Path=/`; idle timeout 8 h, absolute 14 d. Email verification token valid 24 h, password reset 1 h, both single-use and stored hashed. Reset success revokes all sessions. [05 §2.1]
- Login throttling with generic error messages (no user enumeration); reset/verify request endpoints always answer the same way. [05 §2.1]
- Business logic only in `src/modules/<name>/service`; only `repo/` touches Drizzle tables; modules import each other only through `index.ts`. `core` imports no other module. [02 §2, 06 §2]
- `audit_logs` is insert-only (UPDATE/DELETE revoked from `bizos_app`) and written in the same transaction as the change. [03 §5.2]
- Default roles are seeded **per tenant** from templates; a tenant must always keep at least one active Owner. [03 §5.2, review decision]
- Permission codes are `<module>.<resource>.<action>`; services check permissions, never role names. [05 §3.1]
- Phase 1 UI: light/dark theme, green primary accent, English only, LKR, `Asia/Colombo` default time zone. [01 G5]
- URL does not carry a tenant slug in Phase 1 (active tenant lives in the session). *(Planning call.)*

## Review Focus

Failure modes the spec implies but no obvious task test would otherwise cover (each is pinned by a test in the owning task):

1. **Pooled connection reuse leaks tenant context** → after a `withTenant` call for tenant A ends, the next query on the same connection with no context returns zero rows. *(Task 4)*
2. **Email case/whitespace duplicates** (`Bob@X.com ` vs `bob@x.com`) → treated as the same account on register and login. *(Task 8)*
3. **Removing or demoting the last Owner** → rejected with a clear error. *(Task 11)*
4. **Tenant suspended or membership disabled while a session is live** → the very next request fails; no stale cache window longer than the documented 60 s, and suspension busts the cache immediately. *(Task 10)*
5. **Expired, reused, or wrong-purpose tokens** (verify token used for reset, invite used twice) → rejected with the same generic message. *(Task 8, Task 11)*

---

## File Structure (Phase 1)

```
src/lib/           env.ts logger.ts errors.ts ids.ts crypto.ts
src/modules/core/
  index.ts                              public API
  db/        client.ts schema/*.ts rls.ts migrate.ts
  tenancy/   withTenant.ts context.ts provisioning.ts
  auth/      password.ts tokens.ts session.ts login.ts registration.ts mailer.ts throttle.ts
  authz/     permissions.ts scope.ts assert.ts catalog.ts roleTemplates.ts
  audit/     audit.ts outbox.ts
  users/     service/ repo/ validation/
  settings/  service/ repo/            (tenant profile, branches, modules)
src/app/(auth)/…  (app)/…  api/health/route.ts
drizzle/           generated migrations + hand-written 0001_rls.sql style files
scripts/           seed.ts rls-check.ts
tests/integration/ helpers/ + *.test.ts      (real Postgres)
tests/e2e/         auth-and-invite.spec.ts
docker/compose.yml  .github/workflows/ci.yml
```

---

### Task 1: Project scaffold, tooling and CI

**Files:**
- Create: `package.json`, `tsconfig.json`, `next.config.ts`, `eslint.config.mjs`, `.dependency-cruiser.cjs`, `vitest.config.ts`, `.env.example`, `.gitignore`, `.github/workflows/ci.yml`
- Create: `src/lib/env.ts`, `src/lib/logger.ts`, `src/lib/errors.ts`, `src/lib/ids.ts`
- Create: `src/app/layout.tsx`, `src/app/page.tsx`, `src/app/api/health/route.ts`
- Test: `src/lib/env.test.ts`, `src/lib/errors.test.ts`

**Interfaces:**
- Produces:
  - `env: { DATABASE_URL: string; DATABASE_MIGRATOR_URL: string; APP_URL: string; SESSION_PEPPER: string; DATA_ENCRYPTION_KEY: string; SMTP_URL: string; MAIL_FROM: string; NODE_ENV: 'development'|'test'|'production' }` and `parseEnv(raw: Record<string,string|undefined>): Env` in `src/lib/env.ts` (throws listing every missing/invalid variable)
  - `newId(): string` (UUIDv7) in `src/lib/ids.ts`
  - Error classes `NotFoundError`, `ForbiddenError(code?)`, `UnauthenticatedError`, `ValidationError(fieldErrors)`, `ConflictError(code)`, `RateLimitedError(retryAfterSec)` all extending `AppError { status: number; code: string }`
  - `logger.info/warn/error(msg, fields?)` that redacts keys named `password`, `token`, `authorization`, `cookie`

- [ ] **Step 1: Write failing tests** — `env.test.ts`: `parseEnv({})` throws an error whose message names `DATABASE_URL` and `SESSION_PEPPER`; valid input returns typed env. `errors.test.ts`: `new NotFoundError().status === 404`; `new RateLimitedError(30).retryAfterSec === 30`. Also `ids.test.ts`: two `newId()` calls differ and the second sorts after the first.
- [ ] **Step 2: Run** `npx vitest run src/lib` → FAIL (modules missing).
- [ ] **Step 3: Initialize** Next.js (TypeScript, App Router, Tailwind, `src/` dir, no Turbopack requirement), `shadcn/ui` init with green primary token, `lucide-react`; enable `strict` and `noUncheckedIndexedAccess`; implement the three `lib` files per the interfaces.
- [ ] **Step 4: Add** `.dependency-cruiser.cjs` rules: (a) nothing outside `src/modules/X` may import `src/modules/X/*` except `index.ts`; (b) `src/modules/core` may not import any other module; (c) only `**/repo/**` and `**/db/**` may import `drizzle-orm` table schemas; (d) `src/app` and `src/components` may not import `**/repo/**`. Add npm scripts `lint`, `typecheck`, `test`, `test:integration`, `depcheck`.
- [ ] **Step 5: `/api/health`** returns `{ ok: true }` with 200 (database ping added in Task 2).
- [ ] **Step 6: CI workflow** runs lint, typecheck, depcheck, unit tests, then integration tests against a `postgres:16` service container (integration step may be skipped until Task 2 lands).
- [ ] **Step 7: Run** `npm run lint && npm run typecheck && npx vitest run src/lib` → all pass.
- [ ] **Step 8: Commit** `chore: scaffold Next.js app, tooling, env validation, CI`

---

### Task 2: Database infrastructure, roles and test harness

**Files:**
- Create: `docker/compose.yml` (services `postgres` 16 and `mailpit` for local mail), `docker/initdb/01-roles.sql`
- Create: `drizzle.config.ts`, `src/modules/core/db/client.ts`, `src/modules/core/db/migrate.ts`
- Create: `tests/integration/helpers/db.ts`, `tests/integration/helpers/setup.ts`
- Modify: `src/app/api/health/route.ts`, `vitest.config.ts` (second project `integration`), `package.json`
- Test: `tests/integration/db-roles.test.ts`

**Interfaces:**
- Produces:
  - `getAppDb(): Db` (pool as `bizos_app`) and `getMigratorDb(): Db` in `client.ts`; `type Db`, `type Tx` (Drizzle pg transaction type)
  - `runMigrations(): Promise<void>` in `migrate.ts`
  - Test helpers: `createTestDatabase(): Promise<{ appDb: Db; migratorDb: Db; drop(): Promise<void> }>` — creates a fresh uniquely named database, applies all migrations, returns both handles

- [ ] **Step 1: Write failing test** `db-roles.test.ts`: via `createTestDatabase()`, assert (a) `select rolbypassrls, rolsuper from pg_roles where rolname='bizos_app'` is `false,false`; (b) `bizos_app` cannot `CREATE TABLE`; (c) `bizos_migrator` can.
- [ ] **Step 2: Run** `npm run test:integration -- db-roles` → FAIL.
- [ ] **Step 3: Write** `01-roles.sql` creating `bizos_migrator` (owner, `CREATEDB` for tests) and `bizos_app` (login, no bypass); compose file maps ports and passwords from `.env`; `migrate.ts` applies `drizzle/` folder as migrator and grants default privileges (`ALTER DEFAULT PRIVILEGES … GRANT SELECT,INSERT,UPDATE,DELETE ON TABLES TO bizos_app`, same for sequences).
- [ ] **Step 4: Health route** additionally runs `select 1` through `getAppDb()` and returns 503 on failure.
- [ ] **Step 5: Run** `docker compose -f docker/compose.yml up -d` then `npm run test:integration -- db-roles` → PASS.
- [ ] **Step 6: Commit** `feat(db): postgres roles, drizzle config, integration test harness`

---

### Task 3: Core schema and RLS enforcement

**Files:**
- Create: `src/modules/core/db/schema/{platform,identity,tenancy,audit}.ts`, `src/modules/core/db/schema/index.ts`, `src/modules/core/db/rls.ts`
- Create: generated migration plus `drizzle/XXXX_rls.sql` (hand-written, applied by `runMigrations`)
- Create: `scripts/rls-check.ts`
- Test: `tests/integration/rls-coverage.test.ts`, `tests/integration/schema-constraints.test.ts`

**Interfaces:**
- Produces: Drizzle tables, exact names per [03 §5.1–5.3 for Phase 1 scope]:
  - *Global:* `tenants`, `plans`, `modules`, `plan_modules`, `permissions`, `platform_admins`, `users` (email is `citext` unique), `sessions`, `email_tokens`
  - *Tenant-owned (RLS):* `subscriptions`, `tenant_modules`, `tenant_profiles`, `branches`, `memberships`, `roles`, `role_permissions`, `membership_roles`, `invitations`, `audit_logs`, `outbox_events`, `rate_limits` *(global, no RLS; keyed by string)*
  - Composite unique `(tenant_id, id)` on tenant parents (`roles`, `memberships`, `branches`) and composite FKs from children
  - `rlsTables: readonly string[]` exported from `rls.ts`, and `enableTenantRls(table: string): string` returning the SQL for enable + force + `tenant_isolation` policy
- `audit_logs`: `REVOKE UPDATE, DELETE ON audit_logs FROM bizos_app`.
- `memberships`: partial unique index so a user has one non-disabled membership per tenant.

- [ ] **Step 1: Write failing test** `rls-coverage.test.ts`: query `information_schema.columns` for every table with a `tenant_id` column; assert each has `relrowsecurity` and `relforcerowsecurity` true and a policy named `tenant_isolation`. (This is the permanent CI guard that a later phase's new tables must satisfy.)
- [ ] **Step 2: Write failing test** `schema-constraints.test.ts`: as `bizos_app`, `UPDATE audit_logs` and `DELETE FROM audit_logs` raise permission errors; inserting a `role_permissions` row whose `role_id` belongs to another tenant fails the composite FK; inserting `users` with emails differing only by case fails the unique constraint.
- [ ] **Step 3: Run** both → FAIL.
- [ ] **Step 4: Implement** schema files with `citext`/`btree_gist` extensions created in the first migration; write `rls.sql` by calling `enableTenantRls` for every name in `rlsTables`; `scripts/rls-check.ts` runs the same assertion as the coverage test for use in CI and deploys.
- [ ] **Step 5: Run** `npm run test:integration` → PASS.
- [ ] **Step 6: Commit** `feat(core): schema and row-level security for tenancy, identity, audit`

---

### Task 4: `withTenant` and cross-tenant isolation harness

**Files:**
- Create: `src/modules/core/tenancy/withTenant.ts`, `src/modules/core/tenancy/context.ts`
- Create: `tests/integration/helpers/tenants.ts` (fixture factory)
- Test: `tests/integration/tenant-isolation.test.ts`

**Interfaces:**
- Consumes: `getAppDb`, `Tx` (Task 2); tables (Task 3).
- Produces:
  - `type RequestContext = { userId: string; tenantId: string; membershipId: string; employeeId?: string; permissions: ReadonlyMap<string, Scope>; actingAsSupport: boolean; requestId: string; ip: string }` and `type Scope = 'own'|'department'|'branch'|'all'` in `context.ts`
  - `withTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>, db?: Db): Promise<T>` — opens a transaction, runs `select set_config('app.tenant_id', $1, true)` with a validated UUID, runs `fn`
  - Test fixtures: `seedTwoTenants(db): Promise<{ a: {tenantId, userId}; b: {tenantId, userId} }>` using the migrator handle (bypasses RLS)

- [ ] **Step 1: Write failing tests** in `tenant-isolation.test.ts` (pool size 1 for the whole file, so reuse is forced):
  - `reads only own tenant rows`: A and B each have a branch; `withTenant(A, tx => select branches)` returns only A's.
  - `writes into other tenant are rejected`: inserting a branch with `tenant_id = B` inside `withTenant(A)` throws an RLS violation.
  - `no context returns zero rows`: plain `appDb.select().from(branches)` returns `[]`.
  - `context does not leak after transaction`: after `withTenant(A)`, a plain query on the same pool returns `[]` **(Review Focus 1)**.
  - `rejects non-uuid tenant id`: `withTenant("x'; drop table", …)` throws before touching the database.
  - `rollback restores state`: throwing inside `fn` leaves no rows.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `withTenant` using Drizzle `db.transaction`; validate UUID with Zod first.
- [ ] **Step 4: Run** → PASS. Make this file the template: a documented helper `describeTenantIsolation(tableName, insertFor(tenantId), selectAll)` that later phases call for every new table.
- [ ] **Step 5: Commit** `feat(core): withTenant and tenant isolation test harness`

---

### Task 5: Audit log and outbox

**Files:**
- Create: `src/modules/core/audit/audit.ts`, `src/modules/core/audit/outbox.ts`
- Test: `tests/integration/audit.test.ts`

**Interfaces:**
- Consumes: `Tx`, `RequestContext`.
- Produces:
  - `recordAudit(tx: Tx, ctx: Pick<RequestContext,'tenantId'|'userId'|'ip'|'requestId'|'actingAsSupport'>, e: { action: string; entityType: string; entityId?: string; before?: unknown; after?: unknown }): Promise<void>`
  - `recordPlatformAudit(db: Db, e: { actorUserId: string; action: string; entityType: string; entityId?: string; after?: unknown; ip: string }): Promise<void>` (tenant_id null)
  - `publishEvent(tx: Tx, tenantId: string, type: string, payload: unknown): Promise<void>` writing `outbox_events`

- [ ] **Step 1: Write failing tests:** audit row written inside a transaction disappears if the transaction rolls back; `before/after` are stored as JSON; an audit row for tenant A is invisible inside `withTenant(B)`; secrets listed in `redactKeys` (`password`, `token`) are replaced with `"[redacted]"` before storage.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(core): audit log and transactional outbox`

---

### Task 6: Security primitives (passwords, tokens, mailer)

**Files:**
- Create: `src/modules/core/auth/password.ts`, `tokens.ts`, `mailer.ts`, `src/lib/crypto.ts`
- Test: `src/modules/core/auth/password.test.ts`, `tokens.test.ts`, `mailer.test.ts`

**Interfaces:**
- Produces:
  - `hashPassword(plain: string): Promise<string>` (Argon2id), `verifyPassword(hash: string, plain: string): Promise<boolean>`, `validatePasswordPolicy(plain: string): { ok: true } | { ok: false; reason: 'too_short'|'too_common' }` (min 10; reject entries of a bundled list of the 10,000 most common passwords)
  - `generateToken(): { token: string; hash: string }` (256-bit, base64url; hash = SHA-256 hex), `hashToken(token: string): string`
  - `interface Mailer { send(msg: { to: string; subject: string; text: string; html?: string }): Promise<void> }`; `createSmtpMailer(url: string, from: string): Mailer`; `createMemoryMailer(): Mailer & { outbox: Msg[] }` for tests
  - `encryptField(plain: string, keyId?: string): string` and `decryptField(cipher: string): string` (AES-256-GCM, format `v1:<keyId>:<iv>:<tag>:<data>`) in `src/lib/crypto.ts` — used from Phase 2 for NIC/bank values; built now so the key plumbing exists

- [ ] **Step 1: Write failing tests:** hash differs per call and verifies; wrong password fails; `validatePasswordPolicy('short1')` → `too_short`, `'password123'` → `too_common`, a 12-char random string → ok; `hashToken(generateToken().token) === hash`; `encryptField`/`decryptField` round-trip and a tampered ciphertext throws; memory mailer records messages.
- [ ] **Step 2–4:** run (FAIL) → implement → run (PASS).
- [ ] **Step 5: Commit** `feat(core): password hashing, tokens, mailer, field encryption`

---

### Task 7: Sessions, login and throttling

**Files:**
- Create: `src/modules/core/auth/session.ts`, `login.ts`, `throttle.ts`
- Test: `tests/integration/session.test.ts`, `tests/integration/login.test.ts`

**Interfaces:**
- Consumes: password/token primitives (Task 6), `getAppDb`.
- Produces:
  - `createSession(db: Db, input: { userId: string; tenantId: string | null; ip: string; userAgent: string }): Promise<{ token: string; expiresAt: Date }>`
  - `resolveSession(db: Db, token: string): Promise<{ sessionId: string; userId: string; activeTenantId: string | null } | null>` — null if missing, revoked, idle > 8 h, or older than 14 d; touches `last_seen_at`
  - `revokeSession(db, sessionId)`, `revokeAllForUser(db, userId)`, `setActiveTenant(db, sessionId, tenantId)`
  - `login(db: Db, input: { email: string; password: string; ip: string; userAgent: string }): Promise<{ ok: true; token: string; memberships: {tenantId:string;name:string}[] } | { ok: false }>` — one generic failure shape for unknown email, wrong password, unverified email, locked account
  - `checkThrottle(db, key: string, limit: { max: number; windowSec: number }): Promise<void>` throwing `RateLimitedError`; `login` uses keys `login:ip:<ip>` and `login:acct:<normalizedEmail>` and also sets `users.locked_until` after 10 consecutive failures (15 min)

- [ ] **Step 1: Write failing tests:** token stored only as hash; idle (8 h) and absolute (14 d) expiry using an injected clock; `revokeAllForUser` invalidates every session; unknown email and wrong password return the **identical** result and take comparable code path (a dummy hash verify runs for unknown email); 11th failed attempt returns locked even with the correct password; success resets counter; unverified user cannot log in.
- [ ] **Step 2–4:** FAIL → implement (clock injectable as `now: () => Date` parameter defaulting to `new Date`) → PASS.
- [ ] **Step 5: Commit** `feat(core): sessions, login, throttling`

---

### Task 8: Registration, email verification, password reset

**Files:**
- Create: `src/modules/core/auth/registration.ts`, `src/modules/core/auth/emailFlows.ts`, `src/modules/core/auth/validation.ts`
- Test: `tests/integration/registration.test.ts`, `tests/integration/email-flows.test.ts`

**Interfaces:**
- Consumes: Tasks 6–7; `provisionTenant` is defined in Task 9 (this task creates only the user and sends mail; tenant creation happens on first login after verification via the `registerBusiness` flow in Task 9).
- Produces:
  - `normalizeEmail(raw: string): string` (trim, lowercase, NFKC) in `validation.ts`
  - `registerUser(db, mailer, input: { name: string; email: string; password: string }): Promise<{ ok: true }>` — always returns ok (no enumeration); if the email exists, sends a "you already have an account" mail instead
  - `verifyEmail(db, token: string): Promise<{ ok: boolean }>`
  - `requestPasswordReset(db, mailer, email: string, ip: string): Promise<void>` (always resolves; throttled)
  - `resetPassword(db, token: string, newPassword: string): Promise<{ ok: boolean }>` — validates policy, revokes all sessions, marks token used
  - Token `purpose` values `'verify' | 'reset' | 'invite'`; a token only works for its own purpose.

- [ ] **Step 1: Write failing tests:** `Bob@X.com ` and `bob@x.com` register as one account (second sends the "already registered" mail, creates no row) **(Review Focus 2)**; verify token works once, fails after 24 h, fails if reused **(Review Focus 5)**; a verify token submitted to `resetPassword` fails with the same result shape as an expired one; reset revokes existing sessions; weak password rejected with a field error; `requestPasswordReset` for an unknown email resolves without sending mail and without differing in return value.
- [ ] **Step 2–4:** FAIL → implement → PASS (memory mailer, injected clock).
- [ ] **Step 5: Commit** `feat(core): registration, email verification, password reset`

---

### Task 9: Seed catalogs and tenant provisioning

**Files:**
- Create: `src/modules/core/authz/catalog.ts`, `src/modules/core/authz/roleTemplates.ts`, `src/modules/core/tenancy/provisioning.ts`, `scripts/seed.ts`
- Test: `tests/integration/provisioning.test.ts`

**Interfaces:**
- Produces:
  - `corePermissions: readonly { code: string; moduleCode: 'core'; supportsScope: boolean; description: string }[]` — Phase 1 codes: `core.tenant.manage`, `core.module.manage`, `core.user.read`, `core.user.invite`, `core.user.manage`, `core.role.manage`, `core.branch.manage`, `core.audit.read`, `core.dashboard.read`
  - `registerPermissions(moduleCode: string, perms: PermissionDef[])` pattern: each module exports its catalog and `scripts/seed.ts` upserts all (later phases append)
  - `roleTemplates: readonly { key: string; name: string; permissions: { code: string; scope: Scope }[] }[]` with the 11 business roles from [05 §4] (Owner, Business Administrator, HR Manager, HR Officer, Payroll Manager, Payroll Officer, Sales Manager, Sales Representative, Department Manager, Employee, External Accountant) — Phase 1 grants only `core.*` codes; each later phase extends the templates in the same file. Owner template = every permission in the catalog at scope `all`, flagged `is_system`.
  - `provisionTenant(db: Db, input: { name: string; ownerUserId: string; planCode: string; ip: string }): Promise<{ tenantId: string; membershipId: string }>` — in one transaction: create tenant (`status='active'`), `tenant_profiles`, head-office branch, copy role templates into `roles`/`role_permissions`, owner membership with Owner role, trial `subscriptions` row, `tenant_modules` for the plan's modules (always including `core`), audit row
  - Seed data: modules (`core, hrm, attendance, payroll, crm, self_service, reports` with `depends_on`), plans Starter/Business/Professional/Enterprise as **placeholder** limits and module lists (`isActive` true only for Starter and Business during Phase 1 *(planning call)*)

- [ ] **Step 1: Write failing tests:** after `provisionTenant`, tenant has exactly 11 roles, Owner holds every catalog permission, the owner membership has the Owner role, `tenant_modules` contains `core`, a subscription with `status='trial'` exists; a failure injected after the roles step rolls back **everything** (no orphan tenant); two tenants get independent role rows (editing A's Employee role doesn't change B's).
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(core): permission catalog, role templates, tenant provisioning, seed`

---

### Task 10: RequestContext, authorization and gating

**Files:**
- Create: `src/modules/core/authz/permissions.ts`, `scope.ts`, `assert.ts`, `src/modules/core/tenancy/loadContext.ts`
- Test: `tests/integration/request-context.test.ts`, `tests/integration/authz.test.ts`
- Test: `src/modules/core/authz/scope.test.ts`

**Interfaces:**
- Consumes: sessions (Task 7), provisioning (Task 9), `RequestContext` (Task 4).
- Produces:
  - `loadRequestContext(db: Db, sessionToken: string | undefined, meta: { ip: string; requestId: string }): Promise<RequestContext>` — throws `UnauthenticatedError` when no valid session / user disabled; throws `ForbiddenError('TENANT_INACTIVE')` when tenant not `active` or subscription not in `trial|active|grace`; `ForbiddenError('NO_MEMBERSHIP')` when membership missing/disabled. Caches tenant+modules+permissions per `membershipId` in memory for ≤ 60 s; `invalidateTenantCache(tenantId)` and `invalidateMembershipCache(membershipId)` clear it
  - `assertPermission(ctx: RequestContext, code: string): Scope` returns the effective scope (widest across the member's roles) or throws `ForbiddenError`
  - `assertModule(ctx, moduleCode: string): Promise<void>` checks `tenant_modules` enabled and dependencies enabled
  - `widestScope(a: Scope, b: Scope): Scope` with order `own < department < branch < all`
  - `scopeFilterFor(ctx, code, cols: { employeeId?: Column; departmentId?: Column; branchId?: Column }): SQL | undefined` — Phase 1 ships it unit-tested but unused by routes

- [ ] **Step 1: Write failing tests:** no cookie → `UnauthenticatedError`; valid owner → context contains every core permission at `all`; user with two roles gets the widest scope per code; suspended tenant → `TENANT_INACTIVE` **and the suspension takes effect on the next request even with a warm cache** because `suspendTenant` calls `invalidateTenantCache` **(Review Focus 4)**; disabled membership → `NO_MEMBERSHIP` on next request; `assertModule(ctx,'payroll')` throws when not enabled; `widestScope` table tests.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(core): request context, permission and module gating`

---

### Task 11: Users, invitations, roles, tenant settings, branches

**Files:**
- Create (each with `service/`, `repo/`, `validation/` per [07]): `src/modules/core/users/…`, `src/modules/core/settings/…`
- Modify: `src/modules/core/index.ts` (public exports)
- Test: `tests/integration/invitations.test.ts`, `roles.test.ts`, `owner-protection.test.ts`, `settings.test.ts`

**Interfaces:**
- Consumes: `assertPermission`, `withTenant`, `recordAudit`, `Mailer`, token helpers.
- Produces (all take `ctx: RequestContext` first and run inside `withTenant(ctx.tenantId, …)`):
  - `inviteUser(ctx, mailer, input: { email: string; roleIds: string[] }): Promise<{ invitationId: string }>` — needs `core.user.invite`; checks plan `max_users`; 7-day expiry
  - `acceptInvitation(db, input: { token: string; name?: string; password?: string }): Promise<{ ok: boolean }>` — creates the user if new (password required, policy applied) or attaches membership for an existing user; single-use
  - `listMembers(ctx, q: { page: number; pageSize: number; search?: string }): Promise<{ rows: Member[]; total: number }>` (server-side pagination, `pageSize` capped at 100)
  - `setMemberRoles(ctx, membershipId: string, roleIds: string[]): Promise<void>`, `disableMember(ctx, membershipId): Promise<void>` — both refuse to leave the tenant without an active Owner (`ConflictError('LAST_OWNER')`) **(Review Focus 3)** and invalidate the membership cache
  - `listRoles(ctx)`, `createRole(ctx, { name; permissions: {code;scope}[] })`, `updateRolePermissions(ctx, roleId, permissions)` — Owner role is immutable; permission codes validated against the catalog; needs `core.role.manage`
  - `getTenantProfile(ctx)`, `updateTenantProfile(ctx, patch)`, `listModules(ctx)`, `setModuleEnabled(ctx, code, enabled)` (refuses plan-excluded modules and modules whose dependencies are off), `createBranch/updateBranch/listBranches` (plan `max_branches` enforced)

- [ ] **Step 1: Write failing tests:** invite → accept creates membership with chosen roles; the same token twice fails and an expired token fails with identical result **(Review Focus 5)**; inviting beyond `max_users` throws `ConflictError('PLAN_LIMIT')`; demoting/disabling the only Owner throws `LAST_OWNER`, succeeds once a second Owner exists; a user without `core.role.manage` gets `ForbiddenError`; a custom role referencing an unknown permission code is rejected; every mutation writes an audit row; tenant A's admin cannot read or edit tenant B's membership/role by ID (404).
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(core): users, invitations, roles, tenant settings, branches`

---

### Task 12: Auth pages, app shell, dashboard, settings UI

**Files:**
- Create: `src/app/(auth)/{login,register,verify,forgot-password,reset-password,accept-invite}/page.tsx` + server actions
- Create: `src/app/(app)/layout.tsx`, `dashboard/page.tsx`, `settings/{business,users,roles,modules,branches,audit}/page.tsx`
- Create: `src/components/layout/{Sidebar,Topbar,ThemeToggle,TenantSwitcher}.tsx`, `src/components/data-table/DataTable.tsx`, `src/components/feedback/{EmptyState,ConfirmDialog,ErrorBoundary}.tsx`
- Create: `src/modules/core/tenancy/navigation.ts`, `src/middleware.ts` (security headers only)
- Test: `src/modules/core/tenancy/navigation.test.ts`, `tests/e2e/auth-and-invite.spec.ts`

**Interfaces:**
- Consumes: everything above. Pages call only `src/modules/core/index.ts` exports.
- Produces: `buildNavigation(ctx: RequestContext, enabledModules: string[]): NavItem[]` where `NavItem = { key: string; label: string; href: string; icon: string }`; items shown only when the module is enabled **and** a required permission exists (Dashboard, Settings in Phase 1; other entries appear in later phases as disabled-by-gate)
  - Server action `getCtxOrRedirect(): Promise<RequestContext>` used by every `(app)` page; unauthenticated → redirect to `/login`; `TENANT_INACTIVE` → a "workspace suspended" page

- [ ] **Step 1: Write failing unit tests** for `buildNavigation`: Employee-only user sees Dashboard but not Settings; Owner sees both; a module not enabled is omitted even if the permission exists.
- [ ] **Step 2: Write failing Playwright test** `auth-and-invite.spec.ts` (against the dev server with the memory/Mailpit mailer): register → read verify link from Mailpit API → verify → log in → create business "Test Co" → land on dashboard; invite a second email → accept in a fresh browser context → second user sees no "Users" settings item; second user cannot open `/settings/users` (403 page); owner changes second user's role and the item appears on next navigation.
- [ ] **Step 3: Implement** pages with shadcn forms, Zod validation shared with services, field errors from `ValidationError`, loading and empty states, responsive sidebar (drawer on mobile), theme switch persisted in a cookie, green primary token; dashboard shows member count, enabled modules, plan/trial status and recent audit entries (real data only).
- [ ] **Step 4: Security headers** in `middleware.ts`: CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `frame-ancestors 'none'`; login/redirect targets restricted to same-origin relative paths.
- [ ] **Step 5: Run** `npx vitest run` and `npx playwright test` → PASS.
- [ ] **Step 6: Commit** `feat(app): auth pages, app shell, dashboard and settings UI`

---

### Task 13: Platform seed admin, hardening and Phase 1 gate

**Files:**
- Create: `src/modules/platform/{index.ts,service/tenants.ts}`, `scripts/create-platform-admin.ts`, `src/app/(platform)/login/page.tsx`, `src/app/(platform)/tenants/page.tsx`
- Create: `docs/modules/core.md`, `docs/deployment/local-development.md`
- Modify: `docs/architecture/09-development-plan.md` (mark Phase 1 done), `README.md` (root: one-command setup)
- Test: `tests/integration/platform-tenants.test.ts`, `tests/integration/permission-matrix.test.ts`

**Interfaces:**
- Produces:
  - `listTenants(db, actor: PlatformActor, q: { page; pageSize }): Promise<{ rows: TenantSummary[]; total: number }>` where `TenantSummary` has metadata only (name, status, plan, member count, created) — **no business data**
  - `setTenantStatus(db, actor, tenantId, status: 'active'|'suspended', reason: string): Promise<void>` — requires `platform_role` in `super_admin|admin`; writes platform audit; calls `invalidateTenantCache`
  - Platform login uses a separate cookie name `__Host-bizos_platform`; `scripts/create-platform-admin.ts --email --name` creates the first Super Admin and prints a one-time password-set link

- [ ] **Step 1: Write failing tests:** a `support` platform role cannot suspend tenants; `listTenants` result type contains no employee/member names; suspending a tenant makes that tenant's next request fail (reuses Task 10 behavior) and writes a platform audit row; **permission matrix test** generated from `roleTemplates`: for every template × every catalog permission, `assertPermission` result equals the template (guards future edits).
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Gate checks** (run and record output in the PR):
  - `npm run lint && npm run typecheck && npm run depcheck`
  - `npm run test:integration` (includes RLS coverage, tenant isolation, audit immutability)
  - `npx playwright test`
  - `npx tsx scripts/rls-check.ts` exits 0
  - Fresh-clone check: `git clone` into a temp dir → `cp .env.example .env` → `docker compose up -d` → `npm ci && npm run db:migrate && npm run seed && npm run dev` serves `/api/health` 200
- [ ] **Step 6: Write** `docs/modules/core.md` (tables, permissions, events, public API) and update the development plan.
- [ ] **Step 7: Commit** `feat(platform): platform admin seed, Phase 1 hardening and docs`

---

## Self-Review

**Spec coverage ([09] Phase 1 table):** repo/tooling/CI/env → T1; Postgres roles & Drizzle → T2; core schema + RLS + automated check → T3; `withTenant` + cross-tenant harness → T4; audit → T5; auth primitives, sessions, register/verify/login/reset, throttling, `Mailer` → T6–T8; business registration creating tenant + owner + default roles → T9; roles/permissions/scopes engine → T10; invitations, tenant settings, module & plan gating, branches → T9–T11; app shell + dashboard → T12; minimal platform admin, hardening, docs, gate → T13. **Not in Phase 1 (by design):** MFA (Phase 7), Employee/HR tables (Phase 2), `files`/`notifications` tables (added when first used), pg-boss worker (Phase 2 reminders; Phase 1 has no background jobs), self-serve billing.

**Type consistency:** `RequestContext`, `Scope`, `Db`, `Tx`, `withTenant(tenantId, fn)` (Task 4) are used with those exact signatures in Tasks 5, 10, 11. `Mailer` (Task 6) is passed to Tasks 8 and 11. Cache invalidation functions are defined in Task 10 and called from Tasks 11 and 13. `provisionTenant` (Task 9) is the only tenant-creation path and is used by the registration page in Task 12.

**Gate (restated from [09]):** tenant isolation proven (T3, T4 tests green in CI); permission matrix tests pass (T10, T13); sessions revocable (T7, T8); fresh clone runs end to end (T13 step 5).

**Planning calls (reversible):** npm as package manager; Vitest + Playwright; no tenant slug in URLs; only Starter/Business plans active during Phase 1; `login` returns the memberships list so the UI can show a tenant picker; Mailpit for local mail.
