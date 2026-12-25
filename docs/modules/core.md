# Module: core

Status: **Implemented (Phase 1; Phase 2A additions in sections 3, 4 and 12)** · Code: `src/modules/core` (+ `src/modules/platform` for platform-staff operations).
Everything below was derived from the code; when code and this page disagree, the code wins and this page is a bug.

## 1. Tenancy model

- **One database, shared schema.** Every tenant-owned table has a `tenant_id` column and PostgreSQL Row-Level Security (RLS).
- **Roles.** `bizos_app` runs the application (not the table owner, no `BYPASSRLS`). `bizos_migrator` owns the schema and runs migrations/seed/CLI tools. FORCE RLS applies to the owner too, so the migrator does **not** bypass RLS either: test fixtures and migrations that touch tenant tables set the tenant context.
- **Policy** (every table in `rlsTables`, `db/rls.ts`): `tenant_isolation` with `USING` and `WITH CHECK` of `tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid`. No context set means no rows visible and no rows writable.
- **`withTenant(tenantId, fn, db?)`** opens a transaction, validates the UUID, calls `set_config('app.tenant_id', id, true)` (transaction-local, so it can never leak across pooled connections) and runs `fn(tx)`. The tenant id must come from the session, never from client input. `setTenantContext(tx, id)` is provisioning-only (the tenant row is created, then context set, in one transaction); do not call it inside a request `withTenant`. No nested `withTenant`; `fn` must await every query.
- **Enforcement of coverage.** `tests/integration/rls-coverage.test.ts` and `npm run db:rls-check` (both via `findRlsProblems`) fail if a table with `tenant_id` lacks RLS/FORCE/the standard policy, or if any unexpected policy exists.
- **Migrations.** RLS, grants and definer functions live only in hand-written, journaled SQL migrations (`drizzle-kit generate --custom`); never run `drizzle-kit push`.
- **SECURITY DEFINER functions** (owner `bizos_migrator`, `search_path = pg_catalog, public`, `EXECUTE` revoked from PUBLIC and granted to `bizos_app` only). Because FORCE RLS binds the owner, each has a SELECT-only policy `TO bizos_migrator USING (true)` that never applies to `bizos_app`/PUBLIC:

| Function | Migration | Policy it relies on | Returns |
|---|---|---|---|
| `list_user_memberships(p_user_id uuid)` | 0003 | `membership_lookup_definer` on `memberships` | A user's non-disabled memberships with tenant name/status (login has no tenant context) |
| `platform_tenant_stats(p_tenant_ids uuid[])` | 0004 | `subscription_lookup_definer` on `subscriptions` (+ the memberships one) | Per tenant: latest plan code and active member count (aggregates only, max 100 ids) |

  `findRlsProblems` allow-lists exactly these two definer policies.
- **Privileges.** `audit_logs` and `platform_audit_logs`: UPDATE/DELETE/TRUNCATE revoked from `bizos_app` (insert-only). `platform_admins`: UPDATE/DELETE/TRUNCATE revoked (INSERT remains, see limitations).

## 2. Tables

RLS = tenant isolation policy with FORCE RLS. Global tables are protected in the service layer only.

| Table | Purpose | RLS |
|---|---|---|
| `tenants` | A business; `status` (pending/active/suspended/closed), slug | Global |
| `plans` | Plan catalog (code, prices, max employees/users/branches) | Global |
| `modules` | Module catalog (`core`, `hrm`, ...) with `depends_on` | Global |
| `plan_modules` | Modules included in a plan | Global |
| `permissions` | Permission catalog (code, module, supports_scope, description) | Global |
| `subscriptions` | Tenant's plan subscription (`trial/active/grace/past_due/expired/cancelled`) | Yes |
| `tenant_modules` | Modules enabled per tenant | Yes |
| `tenant_profiles` | Business profile (currency, country, timezone, ...) | Yes |
| `branches` | Branches, one optional head office | Yes |
| `memberships` | User-in-tenant (`active/invited/disabled`), optional `employee_id` link (partial unique index: one login per employee) | Yes |
| `roles` | Tenant roles (`key`, `is_system`) | Yes |
| `role_permissions` | Role to permission code with `scope` (`all/own/...`) | Yes |
| `membership_roles` | Membership to role | Yes |
| `invitations` | Pending invitations (`token_hash`, `role_ids`, expiry, optional `employee_id` set when invited from an employee record) | Yes |
| `files` | Uploaded file metadata (storage key, original name, mime, size, sha256, uploader); the bytes live in `FileStorage` | Yes |
| `audit_logs` | Tenant audit trail, insert-only, `tenant_id` NOT NULL | Yes |
| `outbox_events` | Transactional outbox | Yes |
| `users` | Accounts (citext email, argon2id hash, lockout counters, reserved `mfa_secret`) | Global |
| `platform_admins` | Platform staff (`super_admin/admin/support`) | Global |
| `sessions` | Opaque sessions; `kind` = `tenant` or `platform`; only SHA-256 of the token stored | Global |
| `email_tokens` | Single-use hashed tokens, purpose `verify` or `reset` | Global |
| `rate_limits` | Fixed-window counters keyed by string | Global |
| `platform_audit_logs` | Platform-staff audit trail, insert-only | Global |

Tenant child tables reference parents with composite FKs `(tenant_id, id)` so a row can never point at another tenant's parent.

## 3. Permission catalog

Codes are `<module>.<resource>.<action>`. Scope-capable permissions can be granted as `all` or a narrower scope; the others are always `all`.

| Code | Description | supportsScope |
|---|---|---|
| `core.tenant.read` | View business settings and profile | no |
| `core.tenant.manage` | Manage business settings and profile | no |
| `core.module.manage` | Enable and disable modules | no |
| `core.user.read` | View users and memberships | yes |
| `core.user.invite` | Invite users | no |
| `core.user.manage` | Edit, disable and remove users | no |
| `core.role.manage` | Create and edit roles and their permissions | no |
| `core.branch.manage` | Manage branches | no |
| `core.audit.read` | View the audit log | yes |
| `core.dashboard.read` | View the dashboard | no |

(There is no `core.role.read` yet; `listRoles` accepts `core.role.manage`, `core.user.invite` or `core.user.manage`.)

**HRM codes (Phase 2A).** Defined as data in `authz/catalog.ts` (`hrmPermissions`, `moduleCode: "hrm"`; core never imports the hrm module) and part of `allPermissions`:

| Code | supportsScope |
|---|---|
| `hrm.department.read`, `hrm.department.manage` | no |
| `hrm.designation.read`, `hrm.designation.manage` | no |
| `hrm.employee.read` | yes |
| `hrm.employee.create` | no |
| `hrm.employee.update` | yes |
| `hrm.employee.sensitive.read`, `hrm.employee.import` | no |
| `hrm.document.read`, `hrm.document.manage` | yes |
| `hrm.lifecycle.read`, `hrm.lifecycle.manage` | yes |

Meanings and the per-role mapping are in `docs/modules/hrm.md` sections 3 and 4.

## 4. Role templates

Copied per tenant at provisioning. `owner` is computed from the catalog, so new permissions reach **new** tenants automatically. **Existing tenants** are backfilled with `npm run db:backfill-roles` (`--dry-run` to preview): it adds the `hrm.*` codes the templates give to the template roles, only where the role lacks the code at any scope, never touches custom roles (`custom_*`), is idempotent, runs as the migrator role and refuses `NODE_ENV=production` without `--yes`.

| Permission | owner | business_admin | hr_manager, hr_officer, payroll_manager, payroll_officer, sales_manager, sales_rep, department_manager, employee, external_accountant |
|---|---|---|---|
| `core.tenant.read` | all | all | - |
| `core.tenant.manage` | all | - | - |
| `core.module.manage` | all | all | - |
| `core.user.read` | all | all | - |
| `core.user.invite` | all | all | - |
| `core.user.manage` | all | all | - |
| `core.role.manage` | all | all | - |
| `core.branch.manage` | all | all | - |
| `core.audit.read` | all | all | - |
| `core.dashboard.read` | all | all | all |

Phase 2A adds HRM grants to the templates: `owner`, `business_admin` and `hr_manager` hold every `hrm.*` code at `all`; `hr_officer`, `department_manager` (`hrm.employee.read` at `department`), `employee` (`hrm.employee.read` and `hrm.document.read` at `own`), `payroll_manager` and `payroll_officer` hold the subsets listed in `docs/modules/hrm.md` section 3. The table above shows the `core.*` codes only.

This table is pinned by the golden test `tests/integration/permission-matrix.test.ts`: when the permission catalog or the role templates change, update that test (and this table) deliberately.

`owner` is the only `isSystem` role (immutable: `ROLE_IMMUTABLE`). Role boundaries: a caller can only grant permissions it holds (subset rule); only an Owner-role holder may touch Owner memberships; no self role change; the last Owner cannot be removed.

## 5. Public API (`src/modules/core/index.ts`)

Other modules and `src/app` import only from this barrel. Permission = what the service asserts via the `RequestContext`.

**Infrastructure**

| Export | Semantics |
|---|---|
| `getAppDb`, `pingDb`, `closeDbPools`, `Db`, `Tx` | App-role pool (infrastructure only), health ping, shutdown |
| `withTenant`, `setTenantContext` | See section 1 |
| `loadRequestContext(db, token, meta, opts?)` | Session cookie to `RequestContext` (user, tenant, permissions, modules, scope); fresh session/membership/tenant checks every request, cached bundle (section 9) |
| `assertPermission(ctx, code)` -> Scope, `assertModule(ctx, code)`, `widestScope`, `scopeFilterFor` | Authorization helpers; throw `ForbiddenError` |
| `invalidateTenantCache`, `invalidateMembershipCache` | Bust the in-process context cache |
| `recordAudit(tx, ctx, event)`, `recordPlatformAudit(db, event)` | Append audit rows in the caller's transaction; before/after redacted |
| `publishEvent(tx, tenantId, type, payload)` | Write an outbox row in the same transaction |
| `corePermissions`, `allPermissions`, `roleTemplates` | Catalog and templates |
| `seedCatalogs(db)` | Idempotent seed of plans, modules, permissions |

**Auth** (global, no permission): `registerUser`, `verifyEmail`, `requestPasswordReset`, `resetPassword`, `login` (optional `sessionKind`), `createSession`, `resolveSession`, `revokeSession`, `revokeAllForUser`, `setActiveTenant`, `sessionCookieOptions`, `getSessionInfo`, `checkThrottle`, `hashPassword`/`verifyPassword`/`validatePasswordPolicy`/`needsRehash`/`dummyVerify`, `generateToken`/`hashToken`/`timingSafeEqualHex`, `normalizeEmail`, `getMailer`/`createSmtpMailer`/`createMemoryMailer`, validation schemas.

**Tenancy / settings**

| Export | Permission |
|---|---|
| `provisionTenant`, `createBusiness` | Authenticated user without a business (creates tenant, Starter plan, roles, owner) |
| `getTenantProfile` | `core.tenant.read` |
| `updateTenantProfile` | `core.tenant.manage` |
| `listModules` / `setModuleEnabled` | `core.module.manage` |
| `listBranches` | `core.dashboard.read` |
| `createBranch`, `updateBranch` | `core.branch.manage` |
| `inviteUser` | `core.user.invite` (+ subset rule) |
| `acceptInvitation` | Invitation token (no session) |
| `listMembers` | `core.user.read` |
| `setMemberRoles` | `core.user.manage`; additionally `core.role.manage` only to change your own roles or to add/remove the Owner role (touching a current Owner also requires being an Owner); added roles must be covered by your own permissions |
| `disableMember` | `core.user.manage` (also expires the member's pending invitations, audited) |
| `listRoles` | `core.role.manage` or `core.user.invite` or `core.user.manage` |
| `createRole`, `updateRolePermissions` | `core.role.manage` |
| `listAuditLogs` | `core.audit.read` (scope `own` limits to the caller's rows) |
| `getDashboardSummary`, `getShellInfo`, `listMyWorkspaces`, `buildNavigation` | `core.dashboard.read` (recent audit follows the scope of `core.audit.read`: `all` = tenant-wide last 10, `own` = only the caller's actions, other scopes or no permission = panel omitted) |

**Platform support** (used by `src/modules/platform`, which authorizes platform staff): `getPlatformRole`, `getTenantStatus`, `createPlatformAdminUser`, `reissuePlatformAdminToken`, `changeTenantStatusAudited`, `listTenantMetadata`. Tenant status changes go **only** through `changeTenantStatusAudited` (locked, transition-guarded, audited, cache-invalidating); the older unlocked `updateTenantStatus` setter was removed.

`src/modules/platform` exports platform-session login and tenant listing/suspension; mutating actions need `super_admin` or `admin`, `support` is read-only (`PLATFORM_FORBIDDEN`).

## 6. Domain events / outbox

`outbox_events` and `publishEvent` are RLS-protected; producers publish in the same transaction as the change. The payload is stored as given (not redacted): never put secrets in it.

**Consumer (Phase 2B).** Modules subscribe with `registerEventHandler(type, name, handler)` at bootstrap (idempotent by `(type, name)`; `clearEventHandlers()` for tests). A handler is `(tx, { id, tenantId, type, payload }) => Promise<void>` and runs inside the event's tenant transaction, so RLS applies and another tenant's rows are invisible. Audit rows written by handlers use a null actor (system).

`processOutboxBatch({ db?, limitPerTenant?, tenantIds? })` iterates active tenants; per tenant, inside `withTenant`, it locks pending events (`attempts < 5`, `ORDER BY created_at, id FOR UPDATE SKIP LOCKED`, so concurrent consumers take disjoint events) and runs every handler of an event in a **savepoint**. All handlers succeed: `processed_at = now()`. Any failure: that event's handler writes roll back, `attempts` is incremented, a structured error is logged (type, event id, tenant id, handler name, message; never the payload) and the batch continues. After `MAX_ATTEMPTS = 5` failures the event is left unprocessed (poisoned, counted in the result and logged) for manual attention. Events whose type has **no registered handler are left untouched** (selected out by `type = ANY(registered types)`: not processed, no attempt bump, not poisoned), so events published before their handler exists or is deployed are never lost; they are reported as `skippedUnhandled`. A failure outside an event's savepoint (e.g. a lost connection) counts as `failed` for that tenant and the loop continues with the next tenant. Events of tenants that are not `active` are not processed. Logs carry error class and pg `code` only, never the message or payload. Returns `{ tenants, processed, failed, poisoned, skippedUnhandled }`.

Delivery is **at-least-once** (handler writes and `processed_at` commit together, but anything that re-runs an event, such as resetting `processed_at`, runs its handlers again), so handlers must be idempotent.

**No backoff (2B).** There is no `next_attempt_at`: a short outage can exhaust the 5 attempts and poison an event. Re-drive manually with `update outbox_events set attempts = 0 where id = '...'` and run the consumer on a modest schedule (every minute or few). Handlers are registered by `registerEventHandlers()` in `src/app/_lib/eventBootstrap.ts` (no `server-only`, so tsx can load it); the script, the route and `bootstrap.ts` all call it (guard test in `bootstrap.test.ts`). The route processes 50 events per tenant per call, the script 100.

Triggers: `npm run events:process` (exits 1 if anything failed or is poisoned) and `POST /api/internal/events` with `Authorization: Bearer <EVENTS_CRON_SECRET>` (constant-time compare, secret min 32 chars; the route is 404 while the variable is unset and 401 with a wrong bearer; response `Cache-Control: no-store`). Scheduling is left to deployment (cron, pg-boss later).

## 7. Audit actions emitted

Tenant (`audit_logs`): `tenant.provisioned`, `tenant.profile_updated`, `module.enabled`, `module.disabled`, `branch.created`, `branch.updated`, `invitation.sent`, `invitation.accepted`, `invitation.revoked_on_offboarding` (count only), `member.roles_changed`, `member.disabled`, `role.created`, `role.permissions_updated`.
Platform (`platform_audit_logs`): `tenant.suspended`, `tenant.reactivated` (payload `{reason, before, after}`).
Redaction (`redactForAudit`) masks secret-looking keys (password, token, secret, ...), including inside Maps, with a depth cap. Logins and email flows are not audited in Phase 1.

## 8. Error codes

`ForbiddenError`: `PERMISSION_DENIED`, `MODULE_DISABLED`, `NO_ACTIVE_TENANT`, `NO_MEMBERSHIP`, `TENANT_INACTIVE`, `SUBSCRIPTION_INACTIVE`, `OWNER_ROLE_RESTRICTED`, `SELF_ROLE_CHANGE`, `GRANT_EXCEEDS_OWN_PERMISSIONS`, `ROLE_IMMUTABLE`, `USER_NOT_ACTIVE`, `PLATFORM_FORBIDDEN`.
`ConflictError`: `SLUG_TAKEN`, `ALREADY_MEMBER`, `USER_NOT_INVITABLE`, `PLAN_LIMIT`, `LAST_OWNER`, `ROLE_NAME_TAKEN`, `BRANCH_NAME_TAKEN`, `MODULE_NOT_IN_PLAN`, `MODULE_DEPENDENCY_DISABLED`, `MODULE_REQUIRED_BY_OTHER`, `MODULE_CORE_REQUIRED`, `INVALID_TENANT_TRANSITION`.
Phase 2A core codes: `ConflictError` `EMPLOYEE_ALREADY_LINKED`, `MEMBERSHIP_ALREADY_LINKED`, `SELF_LINK_CHANGE`. HRM's login-link codes `LOGIN_ALREADY_LINKED` and `LOGIN_NOT_ACTIVE` are listed in `docs/modules/hrm.md`. HRM codes are listed in `docs/modules/hrm.md` section 10.
Others: `ValidationError` (field errors), `NotFoundError`, `UnauthenticatedError`, `RateLimitedError` (carries retry-after seconds).

## 9. Auth model

- **Sessions.** Opaque 256-bit token; only its SHA-256 is stored. Idle timeout 8 h (derived from `last_seen_at`, touched at most every 60 s), absolute 14 days. `kind` is `tenant` or `platform`; `resolveSession` takes the expected kind. Revocable per session or for all of a user's sessions (done on password reset and takeover-style flows). A session resolves only for an active user.
- **Cookies.** HttpOnly, SameSite=Lax, Path=/, max-age 14 days. In production: `__Host-bizos_session` / `__Host-bizos_platform` with Secure (the `__Host-` prefix needs HTTPS). Otherwise `bizos_session` / `bizos_platform`.
- **Passwords.** Argon2id (m=19456, t=2, p=1), min length 10, max 1024, hand-curated common-password list plus rule checks (repeats, sequences, contains `password`/`bizos`/email local part). No pepper in hashes; `SESSION_PEPPER` is validated but currently reserved for other HMAC uses (tokens are 256-bit random and hashed with plain SHA-256).
- **Tokens.** Email verification 24 h; password reset 1 h; invitation 7 days, format `<tenantId>.<secret>` (the tenant id only picks the RLS partition; the secret is the credential). All single-use and stored hashed. An invitation does not outlive its sender: on accept the inviter must still hold an active membership (user active) and their CURRENT permissions must still cover the invited roles' grants (Owner covers everything), otherwise the identical generic failure is returned before the token is consumed; disabling a member expires their pending invitations.
- **Throttling** (fixed window in `rate_limits`): login 30 per IP and 20 per account per 15 min; register 10 per IP and 5 per email per hour; reset request 10 per IP and 5 per email per hour; business creation 5 per user per 24 h (`createbiz:user:<id>`). When the client IP is `unknown` (`TRUSTED_PROXY_COUNT=0`, no usable `X-Forwarded-For`) the IP-keyed limits are skipped (one shared bucket would throttle the whole site) and only per-account/per-email limits apply. Account lock after 10 consecutive failures for 15 minutes (the lock, not the throttle, answers the 11th attempt). Unknown users get a dummy hash verification to equalize timing; reset requests do not reveal whether an email exists.
- **Mail** is sent detached (not awaited on the request path).
- **Platform admins** are created with `npm run platform:create-admin`; they have no password until they open the one-time link (reset token, 1 h; `--reissue` mints a new one while no password is set).
- **Field encryption.** `DATA_ENCRYPTION_KEY` (AES-256-GCM, `v1:<keyId>:...`); rotation via `DATA_ENCRYPTION_KEY_ID` + `DATA_ENCRYPTION_KEYS_OLD`.

## 10. Caches

`loadRequestContext` reads the session, membership status and tenant status fresh on **every** request. Only the authorization bundle (permissions, enabled modules, employee id, subscription status) is cached, in-process, per membership id: TTL 60 s, max 10 000 entries (oldest-inserted evicted, i.e. FIFO). Services that change roles, modules, subscriptions or tenant status call `invalidateMembershipCache` / `invalidateTenantCache`; an epoch counter stops a racing load from re-caching stale data.

## 11. Known limitations / accepted risks

- **Pending-registration takeover** (accepted by ruling): registering again with an email whose account is still UNVERIFIED replaces its name/password hash, invalidates old verify tokens and revokes sessions, so an attacker can occupy someone's unverified registration; the real owner can re-register the same way. The 5/hour/email throttle is a weak bound. Verified accounts are never touched.
- **Per-process cache invalidation.** With several app instances a change on one is seen by others only after the 60 s TTL.
- **FIFO, not LRU,** eviction in the context cache.
- **Detached mail is not durable.** A process crash or a serverless freeze can drop a verification/reset/invite mail; Phase 1 assumes a single long-lived Node server. Use a queue/outbox later.
- **`bizos_app` keeps INSERT on `platform_admins`** (needed for first-admin creation from the app). UPDATE/DELETE are revoked, but a compromised app connection could insert a platform admin row; role changes/deactivation are operator actions as `bizos_migrator`.
- **Owner-touch rule** protects only the literal `owner` role: a holder of `core.user.manage` can still disable non-Owner admins (rank-based denial of service).
- **`findCurrentPlan` ignores subscription status** (plan limits use the latest subscription regardless of status); status gating happens in `loadRequestContext` (`SUBSCRIPTION_INACTIVE`).
- **Account throttle 20/15 min** exceeds the lock threshold by design; the failure counter does not decay without a lock.
- **Common-password check** is a curated list, not a breach corpus.
- **No audit of logins** and no MFA yet (column reserved; Phase 7).
- Pending maintenance: DB unique index on `lower(branches.name)`, ISO validation of currency/country, move definer policies to a dedicated NOLOGIN role before adding a third definer function.
- **Local-disk files (Phase 2A).** `FILE_STORAGE_DIR` must be an absolute, persistent, backed-up path in production; the database backup does not contain the bytes. There is no antivirus. See risk register S22/S23.
- **Enricher results are cached** with the permission bundle (60 s, per process), like all other grants.
- **Amended migration 0004.** Databases migrated before commit `ec9a406` lack the `platform_admins` REVOKE and the 100-id cap: reset the dev DB (drop it and re-run `npm run db:migrate`).
- **Deferred hardening (Phase 2+):**
  - Definer policies move to a dedicated NOLOGIN role; REQUIRED before adding any view or a third SECURITY DEFINER function.
  - Remove `bizos_app` INSERT on `platform_admins`; add the `afterUpdate` hook.
  - Platform admin creation is not audited (M4).
  - `USER_NOT_INVITABLE` reveals that an email belongs to a disabled account (M6).
  - Prefetch request headers are not handled specially (M10).
  - Staff (platform) session lengths equal tenant sessions (M11).
  - Duplicated small helpers across services (M13).
  - Money values are `number`: switch to string/decimal before payroll (M14).
  - `rate_limits` and `sessions` rows are never pruned (M15).

## 12. Phase 2A additions (HR-agnostic primitives)

Three small pieces that `hrm` builds on. `core` stays free of HR knowledge.

### Files and `FileStorage`

- Table `files` (section 2). Interface `FileStorage` (`put/get/delete` by key) with `getFileStorage()` and `createLocalDiskStorage(dir)`; the local-disk implementation writes under `FILE_STORAGE_DIR` (default `./storage`, git-ignored), keys `<tenantId>/<yyyy>/<uuid>`, never the original name, and refuses keys that escape the root. It performs a lexical check only, with no `realpath`/symlink resolution, so nothing under `FILE_STORAGE_DIR` may be a symlink pointing outside it.
- `validateUpload({ data, kind, maxBytes? })` checks **magic bytes only** (PDF, PNG, JPEG, WebP; the declared MIME and extension are ignored). Zero-byte and oversize files are `ValidationError` on `file`. Documents: `FILE_MAX_BYTES` (default 5 242 880, max 26 214 400); photos: 2 097 152.
- The file service writes the bytes, then in one tenant transaction inserts the `files` row and runs the caller's callback; on any error the bytes are deleted again. Original names are reduced to a safe basename for display. Another tenant's file id resolves to `NotFoundError`.
- Serving is the caller's job and must go through a permission-checked route handler with `Content-Disposition: attachment` (photos inline), `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`.

### Context enrichers

- `registerContextEnricher({ name, load(tx, { membershipId, employeeId? }) })` lets another module add `departmentIds` / `branchIds` to the `RequestContext`. Enrichers run inside the **same tenant transaction** that loads the permission bundle (they must use only `tx`) and their result is cached with the bundle (section 10). Registering the same `name` again replaces it; `clearContextEnrichers()` is for tests.
- `hrm` registers `hrmContextEnricher` in `src/app/_lib/bootstrap.ts`. **Guard test:** `src/app/_lib/bootstrap.test.ts` fails if any file under `src/app` that calls `loadRequestContext(` does not import the bootstrap module, because a context loaded without the enricher would silently have empty department/branch scopes. `getCtxOrRedirect` is the normal entry and imports it.
- Without an enricher result, `department`/`branch` scoped permissions match nothing (fail closed).

### Employee-login link primitives

- `memberships.employee_id` (nullable, composite FK to the HR employee row, partial unique index: one login per employee). `invitations.employee_id` lets an invitation create a membership that is already linked.
- `setMembershipEmployee(ctx, membershipId, employeeId | null)` needs `core.user.manage`; the HR-side permission on the employee is checked by `hrm`. A caller can never change the link on their **own** membership (`SELF_LINK_CHANGE`), which stops privilege escalation through `own` scope. An employee already linked elsewhere is `EMPLOYEE_ALREADY_LINKED`; a login that already has a different employee must be unlinked first (`MEMBERSHIP_ALREADY_LINKED`, guarded inside the UPDATE so concurrent links cannot both succeed; re-linking the same employee is a no-op); an unknown membership, malformed id or an employee from another tenant is `NotFoundError`. The change is audited and invalidates the membership's cached context.
- `inviteUser` accepts an optional `employeeId`, so HR can invite a login directly from an employee record (`inviteEmployeeLogin`; passing `employeeId` needs `core.user.manage` in addition to `core.user.invite`; the hrm wrapper additionally requires `hrm.employee.sensitive.read`, so the `department_manager` and `employee` templates cannot invite or link).
