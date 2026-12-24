// Row-Level Security for tenant-owned tables [03 §3].
//
// Every table with a `tenant_id` column must be listed in `rlsTables` and get `enableTenantRls`
// in a journaled migration (`drizzle-kit generate --custom --name=<x>_rls`). The integration test
// tests/integration/rls-coverage.test.ts and `npm run db:rls-check` enforce both.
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
 * Returns human-readable problems (empty = OK): tenant_id tables in `public` lacking RLS, FORCE
 * or the tenant_isolation policy; and tables in `rlsTables` that do not exist or lack tenant_id.
 */
export async function findRlsProblems(db: Db): Promise<string[]> {
  const r = await db.execute<{
    relname: string;
    relrowsecurity: boolean;
    relforcerowsecurity: boolean;
    has_policy: boolean;
  }>(sql`
    select c.relname, c.relrowsecurity, c.relforcerowsecurity,
      exists (select 1 from pg_policies p
              where p.schemaname = 'public' and p.tablename = c.relname
                and p.policyname = 'tenant_isolation') as has_policy
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and exists (select 1 from pg_attribute a
                  where a.attrelid = c.oid and a.attname = 'tenant_id'
                    and a.attnum > 0 and not a.attisdropped)
    order by c.relname`);

  const problems: string[] = [];
  const found = new Set<string>();
  for (const row of r.rows) {
    found.add(row.relname);
    if (!row.relrowsecurity)
      problems.push(`${row.relname}: row level security not enabled`);
    if (!row.relforcerowsecurity)
      problems.push(`${row.relname}: row level security not forced`);
    if (!row.has_policy)
      problems.push(`${row.relname}: missing tenant_isolation policy`);
    if (!(rlsTables as readonly string[]).includes(row.relname))
      problems.push(`${row.relname}: not listed in rlsTables`);
  }
  for (const name of rlsTables) {
    if (!found.has(name))
      problems.push(
        `${name}: listed in rlsTables but no such table with tenant_id`,
      );
  }

  // Permissive policies are OR'ed: any extra one reaching the app role would bypass isolation.
  const extra = await db.execute<{ tablename: string; policyname: string }>(sql`
    select tablename, policyname from pg_policies
    where schemaname = 'public' and policyname <> 'tenant_isolation' and permissive = 'PERMISSIVE'
      and roles && array['public', 'bizos_app']::name[]
    order by 1, 2`);
  for (const p of extra.rows) {
    problems.push(
      `${p.tablename}: permissive policy ${p.policyname} applies to bizos_app/PUBLIC`,
    );
  }
  return problems;
}
