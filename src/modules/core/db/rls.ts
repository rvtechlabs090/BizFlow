// Row-Level Security for tenant-owned tables [03 §3].
//
// IMPORTANT - where RLS lives:
// - RLS, policies, grants and definer functions live ONLY in hand-written, journaled SQL migrations
//   (created with `npx drizzle-kit generate --custom --name=<name>`). They are NOT in the Drizzle
//   schema or snapshot, so drizzle-kit does not know about them.
// - Never run `drizzle-kit push`: it diffs against the snapshot and would neither create nor keep
//   these objects. Always apply migrations with `npm run db:migrate`.
// - Every migration that adds a table with a `tenant_id` column must also add the table to
//   `rlsTables` and include `enableTenantRls(<table>)` output (`npx tsx scripts/print-rls-sql.ts
//   <table>`). tests/integration/rls-coverage.test.ts and `npm run db:rls-check` (both via
//   findRlsProblems) fail otherwise.
import { sql } from "drizzle-orm";
import type { Db } from "./client";

export const rlsTables = [
  "subscriptions",
  "tenant_modules",
  "tenant_profiles",
  "branches",
  "memberships",
  "roles",
  "role_permissions",
  "membership_roles",
  "invitations",
  "audit_logs",
  "outbox_events",
  "files",
  "departments",
  "designations",
  "employees",
  "employee_emergency_contacts",
  "employment_history",
  "employee_documents",
  "lifecycle_cases",
  "hrm_counters",
  "hrm_settings",
  "leave_types",
  "leave_policies",
  "leave_balances",
  "leave_requests",
  "holidays",
  "approval_steps",
] as const satisfies readonly string[];

const TENANT_EXPR =
  "tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid";
const IDENT = /^[a-z_][a-z0-9_]*$/;

/** SQL that enables + forces RLS on `table` and creates its `tenant_isolation` policy. */
export function enableTenantRls(table: string): string {
  if (!IDENT.test(table))
    throw new Error(
      `enableTenantRls: invalid table name ${JSON.stringify(table)}`,
    );
  return [
    `ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY;`,
    `CREATE POLICY tenant_isolation ON "${table}" USING (${TENANT_EXPR}) WITH CHECK (${TENANT_EXPR});`,
  ].join("--> statement-breakpoint\n");
}

/**
 * The only policies besides `tenant_isolation` that may exist: SELECT-only, scoped to the table
 * owner `bizos_migrator`, so SECURITY DEFINER functions can read across tenants (see 0003/0004).
 * Anything else (even a policy for another role) is reported, so a stray policy cannot slip in.
 */
export const allowedDefinerPolicies: readonly { table: string; name: string }[] = [
  { table: "memberships", name: "membership_lookup_definer" },
  { table: "subscriptions", name: "subscription_lookup_definer" },
];

/** How PostgreSQL 16 deparses TENANT_EXPR in pg_policies / pg_get_expr. */
export const TENANT_EXPR_DEPARSED =
  "(tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)";

const CMD_NAMES: Record<string, string> = {
  "*": "ALL",
  r: "SELECT",
  a: "INSERT",
  w: "UPDATE",
  d: "DELETE",
};

/**
 * Returns human-readable problems (empty = OK). Single source of truth for the RLS guard, used by
 * the coverage test and `npm run db:rls-check`. Checks, for every `public` table with tenant_id:
 * RLS enabled and forced; a `tenant_isolation` policy that is PERMISSIVE, FOR ALL, TO PUBLIC, with
 * the standard expression as both USING and WITH CHECK; listed in `rlsTables`. Also flags
 * `rlsTables` entries without such a table, and any other permissive policy (on any public table)
 * reaching bizos_app directly, through PUBLIC, or through a role bizos_app is a member of. Also flags
 * any view in `public` over a tenant table without `security_invoker=true`, and any materialized view
 * over a tenant table.
 */
export async function findRlsProblems(db: Db): Promise<string[]> {
  const r = await db.execute<{
    relname: string;
    relrowsecurity: boolean;
    relforcerowsecurity: boolean;
    has_policy: boolean;
    polcmd: string | null;
    polpermissive: boolean | null;
    roles: string[] | null;
    qual: string | null;
    with_check: string | null;
  }>(sql`
    select c.relname, c.relrowsecurity, c.relforcerowsecurity,
      p.oid is not null as has_policy,
      p.polcmd::text as polcmd,
      p.polpermissive,
      (select array_agg(case when x.r = 0 then 'public' else pg_get_userbyid(x.r)::text end
                        order by 1)
         from unnest(p.polroles) as x(r))::text[] as roles,
      pg_get_expr(p.polqual, p.polrelid) as qual,
      pg_get_expr(p.polwithcheck, p.polrelid) as with_check
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    left join pg_policy p on p.polrelid = c.oid and p.polname = 'tenant_isolation'
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and exists (select 1 from pg_attribute a
                  where a.attrelid = c.oid and a.attname = 'tenant_id'
                    and a.attnum > 0 and not a.attisdropped)
    order by c.relname`);

  const problems: string[] = [];
  const found = new Set<string>();
  for (const row of r.rows) {
    const t = row.relname;
    found.add(t);
    if (!row.relrowsecurity)
      problems.push(`${t}: row level security not enabled`);
    if (!row.relforcerowsecurity)
      problems.push(`${t}: row level security not forced`);
    if (!row.has_policy) {
      problems.push(`${t}: missing tenant_isolation policy`);
    } else {
      const cmd = CMD_NAMES[row.polcmd ?? ""] ?? String(row.polcmd);
      if (cmd !== "ALL")
        problems.push(
          `${t}: tenant_isolation must cover ALL commands (has ${cmd})`,
        );
      if (!row.polpermissive)
        problems.push(`${t}: tenant_isolation must be PERMISSIVE`);
      const roles = row.roles ?? [];
      if (roles.length !== 1 || roles[0] !== "public") {
        problems.push(
          `${t}: tenant_isolation must apply to PUBLIC (has ${roles.join(",")})`,
        );
      }
      if (row.qual !== TENANT_EXPR_DEPARSED) {
        problems.push(
          `${t}: tenant_isolation USING expression is not the standard tenant expression`,
        );
      }
      if (row.with_check === null) {
        problems.push(`${t}: tenant_isolation has no WITH CHECK expression`);
      } else if (row.with_check !== TENANT_EXPR_DEPARSED) {
        problems.push(
          `${t}: tenant_isolation WITH CHECK expression is not the standard tenant expression`,
        );
      }
    }
    if (!(rlsTables as readonly string[]).includes(t))
      problems.push(`${t}: not listed in rlsTables`);
  }
  for (const name of rlsTables) {
    if (!found.has(name))
      problems.push(
        `${name}: listed in rlsTables but no such table with tenant_id`,
      );
  }

  // Permissive policies are OR'ed: any extra one reaching the app role would bypass isolation.
  // Role 0 in polroles means PUBLIC. tenant_isolation on tenant_id tables is validated above.
  const extra = await db.execute<{
    relname: string;
    polname: string;
    via: string;
  }>(sql`
    select c.relname, p.polname,
      case when x.r = 0 then 'PUBLIC' else pg_get_userbyid(x.r)::text end as via
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral unnest(p.polroles) as x(r)
    where n.nspname = 'public' and p.polpermissive
      and (x.r = 0 or pg_has_role('bizos_app', x.r, 'member'))
      and not (p.polname = 'tenant_isolation'
               and exists (select 1 from pg_attribute a
                           where a.attrelid = c.oid and a.attname = 'tenant_id'
                             and a.attnum > 0 and not a.attisdropped))
    order by 1, 2, 3`);
  for (const e of extra.rows) {
    problems.push(
      `${e.relname}: permissive policy ${e.polname} reaches bizos_app (via ${e.via})`,
    );
  }

  const others = await db.execute<{
    relname: string;
    polname: string;
    polcmd: string;
    polpermissive: boolean;
    roles: string[];
    reaches_app: boolean;
  }>(sql`
    select c.relname, p.polname, p.polcmd::text as polcmd, p.polpermissive,
      (select array_agg(case when x.r = 0 then 'public' else pg_get_userbyid(x.r)::text end order by 1)
         from unnest(p.polroles) as x(r))::text[] as roles,
      exists (select 1 from unnest(p.polroles) as x(r)
              where x.r = 0 or pg_has_role('bizos_app', x.r, 'member')) as reaches_app
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and p.polname <> 'tenant_isolation'
    order by 1, 2`);
  for (const o of others.rows) {
    // Permissive policies reaching bizos_app are already reported above.
    if (o.reaches_app && o.polpermissive) continue;
    const listed = allowedDefinerPolicies.some((a) => a.table === o.relname && a.name === o.polname);
    const shapeOk = o.polcmd === "r" && o.roles.length === 1 && o.roles[0] === "bizos_migrator";
    if (!listed) problems.push(`${o.relname}: unexpected policy ${o.polname}`);
    else if (!shapeOk) {
      problems.push(`${o.relname}: definer policy ${o.polname} must be SELECT-only for bizos_migrator`);
    }
  }

  // Views run with their OWNER's rights unless security_invoker=true, so a plain view over a
  // tenant table would bypass RLS for the app role. Materialized views cannot be security
  // invokers at all, so any matview over a tenant table is a problem too.
  const views = await db.execute<{ relname: string; relkind: string; invoker: boolean }>(sql`
    select distinct v.relname, v.relkind::text as relkind,
      coalesce('security_invoker=true' = any (v.reloptions)
               or 'security_invoker=on' = any (v.reloptions), false) as invoker
    from pg_class v
    join pg_namespace vn on vn.oid = v.relnamespace
    join pg_rewrite rw on rw.ev_class = v.oid
    join pg_depend d on d.classid = 'pg_rewrite'::regclass and d.objid = rw.oid
                    and d.refclassid = 'pg_class'::regclass and d.refobjid <> v.oid
    join pg_class t on t.oid = d.refobjid and t.relkind in ('r', 'p')
    where vn.nspname = 'public' and v.relkind in ('v', 'm')
      and exists (select 1 from pg_attribute a
                  where a.attrelid = t.oid and a.attname = 'tenant_id'
                    and a.attnum > 0 and not a.attisdropped)
    order by 1`);
  for (const v of views.rows) {
    if (v.relkind === "m") {
      problems.push(`${v.relname}: materialized view over a tenant table cannot enforce RLS`);
    } else if (!v.invoker) {
      problems.push(`${v.relname}: view over a tenant table must set security_invoker=true`);
    }
  }
  return problems;
}
