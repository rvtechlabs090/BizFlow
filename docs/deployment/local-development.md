# Local development

## Prerequisites

- Node.js 24 and npm 11
- Docker Desktop (runs PostgreSQL 16 and Mailpit via `docker/compose.yml`)

## Setup

```bash
cp .env.example .env     # local-dev defaults work as-is (Windows PowerShell: Copy-Item .env.example .env)
npm run db:up            # PostgreSQL 16 on host port 5433 + Mailpit
npm ci
npm run db:migrate       # applies drizzle/ migrations as bizos_migrator
npm run seed             # plans, modules, permission catalog (idempotent)
npm run dev              # http://localhost:3000
```

- App: <http://localhost:3000>
- Mailpit (catches all outgoing mail: verification, reset and invitation links): <http://localhost:8025> (SMTP on port 1025)
- Postgres: `localhost:5433` (bound to 127.0.0.1) (`POSTGRES_HOST_PORT`); roles `bizos_app` (runtime) and `bizos_migrator` (schema owner) are created by `docker/initdb`.

Then open `/register`, create a business owner, open the verification link in Mailpit, log in and finish `/onboarding`.

Never run `drizzle-kit push`: RLS, grants and definer functions live in hand-written journaled migrations. Always use `npm run db:migrate`.

## First platform admin

```bash
npm run platform:create-admin -- --email you@example.com --name "Your Name"
```

Prints a one-time password-set link (stdout only, valid 1 hour). The link host comes from `APP_URL`, so set it to the URL you will open. Open the link, set a password, then sign in at the platform login. The script refuses an email that already belongs to a user (exit code 1, "A user with this email already exists; nothing was changed"). If the link expired before a password was set:

```bash
npm run platform:create-admin -- --email you@example.com --reissue
```

`--reissue` only works for an active platform admin that has not set a password yet; otherwise it exits 1 with `Not eligible: needs an active platform admin that has not set a password yet.`

## Tests and checks

| What | Command |
|---|---|
| Unit tests | `npm run test` |
| Integration tests (real Postgres; each run creates and drops its own scratch databases using `DATABASE_ADMIN_URL`) | `npm run test:integration` |
| End-to-end (Playwright; builds the app against a throwaway `bizos_e2e_*` database, ~1 min). Needs Mailpit up (`npm run db:up`) and a browser once: `npx playwright install chromium` | `npm run test:e2e` |
| RLS coverage check against the migrated DB | `npm run db:rls-check` |
| Module-boundary check | `npm run depcheck` |
| Lint / types | `npm run lint`, `npm run typecheck` |
| Production build | `npm run build` |

CI (`.github/workflows/ci.yml`) cancels superseded runs per ref and runs lint, typecheck, depcheck, unit, build, integration, migrations + rls-check; a separate `e2e` job (Postgres + Mailpit service containers, Playwright chromium) runs `npm run test:e2e`.

## Environment variables

Validated at startup by `src/lib/env.ts` (the server refuses to boot on an invalid config; see `src/instrumentation.ts`).

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | yes | App connection, role `bizos_app` (no BYPASSRLS) |
| `DATABASE_MIGRATOR_URL` | yes | Schema owner `bizos_migrator`; used by `db:migrate`, `seed`, `platform:create-admin` |
| `APP_URL` | yes | Public base URL (used in emailed links) |
| `SESSION_PEPPER` | yes | At least 32 chars. `openssl rand -hex 32` |
| `DATA_ENCRYPTION_KEY` | yes | Base64 of exactly 32 bytes. `openssl rand -base64 32` |
| `DATA_ENCRYPTION_KEY_ID` | no (`k1`) | Label of the current key in encrypted payloads; change when rotating |
| `DATA_ENCRYPTION_KEYS_OLD` | no | JSON map `keyId -> base64 key` for rotated-out keys; must not contain the current id |
| `SMTP_URL` | yes | e.g. `smtp://localhost:1025` (Mailpit) |
| `MAIL_FROM` | yes | Sender, e.g. `BizOS <no-reply@bizos.local>` |
| `NODE_ENV` | yes | `development`, `test` or `production` |
| `TRUSTED_PROXY_COUNT` | no (`1`) | Number of reverse proxies in front of the app; the real client IP is the Nth `X-Forwarded-For` entry from the right. `0` only when the app is not behind any proxy: the client IP then becomes `unknown` and per-IP throttling is skipped (per-account/per-email limits still apply) |

`.env.example` also holds Docker/test-only values that the app does not read: `POSTGRES_HOST_PORT`, `POSTGRES_SUPERUSER_PASSWORD`, `BIZOS_MIGRATOR_PASSWORD`, `BIZOS_APP_PASSWORD`, `DATABASE_ADMIN_URL` (superuser URL used only by integration tests to create scratch roles/databases).

### Reverse proxy

Set `TRUSTED_PROXY_COUNT` to the number of reverse proxies in front of the app (default 1). Client IPs drive login/register throttling and audit rows, so a wrong value either lets clients spoof their IP (too low) or collapses everyone onto the proxy IP (too high).

- `0` is only for an app that is not behind any proxy: the client IP is then `unknown`. Consequence: **no per-IP throttling** (login/register/reset IP limits are skipped rather than shared by everyone); only per-account and per-email limits remain. Behind a proxy keep the default (1) or the real proxy count.
- Never expose the app directly to the internet while the count is 1 or more: clients could then send their own `X-Forwarded-For` and spoof their IP.
- Each proxy must append the address it saw to `X-Forwarded-For`.

## Platform console

Platform staff sign in at `/platform/login` and manage tenants at `/platform/tenants`. Create the first admin with `npm run platform:create-admin` (above).

## Production notes

- `npm run build && npm run start` with the example `.env` **fails by design**: with `NODE_ENV=production` the placeholder `DATA_ENCRYPTION_KEY` is rejected at boot (the process logs the problem and exits with code 1). Generate a real key first and put it in the environment: `openssl rand -base64 32` (or `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`), plus `SESSION_PEPPER` via `openssl rand -hex 32`.
- The Docker services publish their ports on `127.0.0.1` only (Postgres 5433, Mailpit 1025/8025). After pulling this change, recreate the containers (`npm run db:up` after `docker compose ... down`, or `up -d --force-recreate`) to apply it.

- Serve over HTTPS only: in production session cookies are named `__Host-bizos_session` / `__Host-bizos_platform` with `Secure`; browsers reject them over plain http.
- `NODE_ENV=production` rejects the all-bytes-equal placeholder `DATA_ENCRYPTION_KEY` from `.env.example`, and the server fails at boot (not on first use). Generate real secrets; never reuse the example values.
- Run migrations as the migrator role (`DATABASE_MIGRATOR_URL`), not the app role, before starting a new version: `npm run db:migrate`, then `npm run db:rls-check`.
- Run a single long-lived Node server in Phase 1 (`npm run build && npm run start`): verification/reset/invitation mail is sent detached (not durable on serverless) and the authorization cache is per process (60 s staleness across instances). See `docs/modules/core.md` section 11.
- Set `SMTP_URL`/`MAIL_FROM` to a real provider; Mailpit is dev-only.
