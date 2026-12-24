# 05 · Authentication & Authorization Architecture

Status: **Draft for review**

## 1. Principles

1. Authorization is decided **on the server, in the service layer**; the UI hides things only for convenience.
2. Tenant comes from the **session**, never from client input.
3. Permissions are granular strings; roles are just named bundles. Code checks permissions, never role names.
4. Deny by default. Every service function begins with explicit checks.
5. Every sensitive action is audited.

## 2. Authentication

### 2.1 Approach
Own implementation (small, auditable) with **opaque server-side sessions in PostgreSQL**, not stateless JWTs, so sessions can be revoked instantly (suspended user, password change, "log out everywhere").

| Aspect | Design |
|---|---|
| Password hashing | Argon2id (tuned for server memory), per-user salt; optional pepper from env |
| Password policy | Min 10 chars, breached-password check against a local k-anonymity list or simple common-password list; no forced rotation |
| Session token | 256-bit random, sent in cookie; DB stores only SHA-256 hash |
| Cookie | `HttpOnly; Secure; SameSite=Lax; Path=/`, `__Host-` prefix |
| Lifetime | Idle timeout 8 h, absolute 14 d; "remember me" optional; rotate token on login and on privilege change |
| CSRF | SameSite + Origin/Host check on every mutating request; Server Actions' built-in protection kept on |
| Login throttling | Per account + per IP counters in `rate_limits`; exponential delay, temporary lock, generic error messages (no user enumeration) |
| Email verification | Required before first tenant access; single-use hashed token, 24 h |
| Password reset | Single-use hashed token, 1 h; invalidates all sessions on success; always responds "if the email exists…" |
| Invitations | Token-based; invited user sets password or joins with existing account |
| MFA | TOTP in Phase 7 (mandatory option for Owner/Payroll roles); schema column reserved now |
| Security headers | CSP, HSTS, X-Content-Type-Options, Referrer-Policy, frame-ancestors none |
| Platform admin login | Separate login route and cookie name; MFA required from day one of commercial release |

### 2.2 Multi-business users
`users` is global; `memberships` links to tenants. After login:
- one active membership → enter it directly;
- several → tenant picker; chosen tenant stored in `sessions.active_tenant_id`;
- switching tenant re-resolves permissions and writes an audit row.

## 3. Authorization model

Three independent gates, then a data-scope filter:

```
1. Tenant gate   tenant.status = active  AND subscription usable (trial/active/grace)
2. Module gate   module enabled for tenant AND included in plan AND dependencies enabled
3. Permission    ctx.permissions has "module.resource.action"
4. Data scope    own | department | branch | all   (applied in the query, not after)
```

### 3.1 Permission naming
`<module>.<resource>.<action>`, e.g. `hrm.employee.read`, `hrm.employee.update`, `hrm.leave.approve`, `attendance.record.correct`, `payroll.run.prepare`, `payroll.run.approve`, `payroll.run.finalize`, `payroll.payslip.read`, `payroll.statutory.manage`, `core.user.invite`, `core.role.manage`, `crm.lead.read`.

Permissions that support scope store it on the role grant (`role_permissions.scope`). Example: Department Manager has `hrm.leave.approve` with scope `department`; HR Manager has it with `all`; Employee has `hrm.leave.read` with `own`.

### 3.2 Scope resolution

| Scope | SQL predicate (added by repository helper) |
|---|---|
| `own` | `employee_id = ctx.employeeId` |
| `department` | `department_id IN (departments the user heads or manages)` |
| `branch` | `branch_id IN (user's branches)` |
| `all` | tenant only (RLS) |

Scope helpers are **centralized** (`authz/scope.ts`) so each module doesn't reinvent them. Multiple roles combine by taking the **widest** scope per permission.

### 3.3 Segregation of duties (payroll)
- `payroll.run.prepare` and `payroll.run.approve` by the **same user on the same run** is rejected, unless tenant setting `payroll.allow_self_approval = true` (default false; change is audited; wizard sets it true for single-person tenants with an explicit warning).
- Finalizing requires `payroll.run.finalize` and a re-authentication (password prompt) for the action.
- A user cannot approve a run that includes only their own pay unless another approver is impossible and self-approval is enabled.

### 3.4 Extra protections for payroll/salary data
- Salary fields are returned only with `payroll.salary.read`; HR Officers lack it by default.
- Bulk exports of payroll data require `payroll.export` and are audited with row counts.
- Payslip downloads by anyone other than the owner are audited.

## 4. Default role matrix (templates copied into each tenant)

Legend: **A** = all scope, **D** = department, **O** = own, **R** = read-only, ✓ = full, – = none. Editable per tenant except Owner.

| Capability | Owner | Admin | HR Mgr | HR Off | Payroll Mgr | Payroll Off | Sales Mgr | Sales Rep | Dept Mgr | Employee | Ext. Accountant |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Tenant settings, modules, billing view | ✓ | ✓ | – | – | – | – | – | – | – | – | – |
| Users & roles management | ✓ | ✓ | – | – | – | – | – | – | – | – | – |
| Employee records (non-salary) | A | A | A | A (no delete) | R | R | – | – | D (R) | O (R, limited edit) | – |
| Departments/designations | ✓ | ✓ | ✓ | R | R | R | – | – | R | R | – |
| Lifecycle (onboard/exit) | ✓ | – | ✓ | prepare | – | – | – | – | – | – | – |
| Leave: apply | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | O | – |
| Leave: approve | A | – | A | – | – | – | – | – | D | – | – |
| Leave types/policies | ✓ | ✓ | ✓ | – | – | – | – | – | – | – | – |
| Attendance view | A | A | A | A | A | A | – | – | D | O | – |
| Attendance correct/approve | A | – | A | prepare | – | – | – | – | D | request | – |
| Shifts, OT rules | ✓ | ✓ | ✓ | – | – | – | – | – | – | – | – |
| OT approve | A | – | A | – | – | – | – | – | D | – | – |
| Salary structures | R | – | – | – | ✓ | ✓ | – | – | – | O (R) | R |
| Pay components & statutory rules | R | – | – | – | ✓ | R | – | – | – | – | R |
| Payroll run: prepare | – | – | – | – | ✓ | ✓ | – | – | – | – | – |
| Payroll run: approve | ✓ | – | – | – | ✓ | – | – | – | – | – | – |
| Payroll run: finalize | ✓ | – | – | – | ✓ | – | – | – | – | – | – |
| Payslips | A | – | – | – | A | A | – | – | – | O | A (R) |
| Payroll & statutory reports | ✓ | R | – | – | ✓ | ✓ | – | – | – | – | R |
| CRM customers/leads | ✓ | ✓ | – | – | – | – | A | O (assigned) | – | – | – |
| CRM reports | ✓ | R | – | – | – | – | ✓ | O | – | – | – |
| HR / attendance reports | ✓ | R | ✓ | R | R | R | – | – | D | – | – |
| Audit log view | ✓ | R | – | – | – | – | – | – | – | – | R (payroll only) |

Platform roles (separate table `platform_admins`, separate permission namespace `platform.*`):

| Capability | Super Admin | Platform Admin | Support Admin |
|---|---|---|---|
| Manage platform admins / settings | ✓ | – | – |
| Plans & pricing | ✓ | ✓ | – |
| Create / suspend / activate tenants | ✓ | ✓ | – |
| View tenant metadata (name, plan, usage counts) | ✓ | ✓ | ✓ |
| View tenant business data | **never by default** | **never by default** | only with active `support_access_grant`, read-only unless grant says otherwise |
| Platform audit log | ✓ | R | R (own actions) |

## 5. Support (break-glass) access flow

1. Tenant Owner/Admin clicks "Allow BizOS support" → picks scope (e.g. HRM only, not payroll), duration (max 72 h), reason.
2. Row in `support_access_grants`; the tenant sees active grants and can revoke instantly.
3. Support staff selects the tenant; service verifies an active grant; context carries `acting_as_support=true`; scopes limited to the grant.
4. Every read/write is logged to `audit_logs` with the support user; salary/bank/NIC fields are masked unless the grant explicitly includes payroll.
5. Grant expiry or revoke ends access on the next request (checked per request, not cached).

## 6. Implementation sketch

```ts
// service layer
export async function approveLeave(ctx: RequestContext, input: ApproveLeaveInput) {
  assertTenantActive(ctx)
  assertModule(ctx, 'hrm')
  assertPermission(ctx, 'hrm.leave.approve')

  return withTenant(ctx, async (tx) => {
    const req = await leaveRepo.getForUpdate(tx, input.id, scopeFilter(ctx, 'hrm.leave.approve'))
    if (!req) throw new NotFoundError()            // out-of-scope looks like "not found"
    if (req.employeeId === ctx.employeeId) throw new ForbiddenError('SELF_APPROVAL')
    // ... state machine, balance check, update, audit, outbox
  })
}
```

Out-of-scope or other-tenant records return **404**, not 403, to avoid leaking existence.

## 7. Session context resolution (per request)

1. Read cookie → hash → `sessions` row (not revoked, not expired).
2. Load `users` (status ok) and `memberships` for `active_tenant_id` (status active).
3. Load tenant status, subscription state, enabled modules (cached ~60 s in memory, invalidated on change).
4. Load role permissions + scopes (cached per membership, version-stamped; cache bust on role edit).
5. Build `RequestContext`. Any failure → redirect to login or a clear "workspace suspended" page.

## 8. Testing requirements (must pass before Phase 1 sign-off)

- Cross-tenant matrix test: for every repository function, tenant A's context cannot read/write tenant B rows (also with RLS disabled in app code, to prove the DB layer alone holds).
- Permission matrix test generated from the table in section 4.
- Scope tests: department manager cannot see other departments; employee cannot see colleague's payslip by guessing IDs.
- Session tests: revoked/expired/suspended-tenant sessions fail.
- Brute force and enumeration tests on login/reset.
