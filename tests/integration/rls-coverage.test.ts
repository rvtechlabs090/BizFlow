// Permanent CI guard: every table with a tenant_id column must have RLS enabled AND forced, and
// carry the standard `tenant_isolation` policy. A later phase that adds a tenant table without
// calling enableTenantRls (and adding it to rlsTables) fails here.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { findRlsProblems, rlsTables } from "@/modules/core/db/rls";
import { createTestDatabase, type TestDatabase } from "./helpers/db";

const EXPECTED_EXPR =
  "(tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)";

describe("RLS coverage", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  async function tenantTables(): Promise<string[]> {
    const r = await t.migratorDb.execute<{ table_name: string }>(sql`
      select c.table_name
      from information_schema.columns c
      join information_schema.tables tb
        on tb.table_schema = c.table_schema and tb.table_name = c.table_name
      where c.table_schema = 'public' and c.column_name = 'tenant_id' and tb.table_type = 'BASE TABLE'
      order by 1`);
    return r.rows.map((x) => x.table_name);
  }

  it("finds the Phase 1 tenant-owned tables (guard against a vacuous pass)", async () => {
    const tables = await tenantTables();
    for (const name of [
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
    ]) {
      expect(tables).toContain(name);
    }
  });

  it("every tenant_id table has RLS enabled and forced, with a tenant_isolation policy", async () => {
    const tables = await tenantTables();
    const r = await t.migratorDb.execute<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
      has_policy: boolean;
    }>(sql`
      select c.relname, c.relrowsecurity, c.relforcerowsecurity,
        exists (select 1 from pg_policies p
                where p.schemaname = 'public' and p.tablename = c.relname
                  and p.policyname = 'tenant_isolation') as has_policy
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'`);
    const byName = new Map(r.rows.map((x) => [x.relname, x]));
    const bad = tables.filter((name) => {
      const row = byName.get(name);
      return (
        !row ||
        !row.relrowsecurity ||
        !row.relforcerowsecurity ||
        !row.has_policy
      );
    });
    expect(bad).toEqual([]);
  });

  it("tenant_isolation uses the standard expression for USING and WITH CHECK, for all commands", async () => {
    const r = await t.migratorDb.execute<{
      tablename: string;
      cmd: string;
      permissive: string;
      qual: string;
      with_check: string;
    }>(sql`
      select tablename, cmd, permissive, qual, with_check from pg_policies
      where schemaname = 'public' and policyname = 'tenant_isolation' order by tablename`);
    expect(r.rows.length).toBe((await tenantTables()).length);
    for (const p of r.rows) {
      expect({
        table: p.tablename,
        cmd: p.cmd,
        permissive: p.permissive,
        qual: p.qual,
        with_check: p.with_check,
      }).toEqual({
        table: p.tablename,
        cmd: "ALL",
        permissive: "PERMISSIVE",
        qual: EXPECTED_EXPR,
        with_check: EXPECTED_EXPR,
      });
    }
  });

  it("no other permissive policy widens access for bizos_app or PUBLIC", async () => {
    const r = await t.migratorDb.execute<{
      tablename: string;
      policyname: string;
    }>(sql`
      select tablename, policyname from pg_policies
      where schemaname = 'public' and policyname <> 'tenant_isolation'
        and permissive = 'PERMISSIVE'
        and (roles && array['public','bizos_app']::name[])`);
    expect(r.rows).toEqual([]);
  });

  it("rlsTables lists exactly the tables that have a tenant_id column", async () => {
    expect([...rlsTables].sort()).toEqual(await tenantTables());
  });

  it("findRlsProblems reports nothing on the migrated schema", async () => {
    expect(await findRlsProblems(t.migratorDb)).toEqual([]);
  });

  it("findRlsProblems flags a tenant_id table without RLS", async () => {
    await t.migratorDb.execute(
      sql`create table rls_probe (id uuid primary key, tenant_id uuid not null)`,
    );
    try {
      const problems = await findRlsProblems(t.migratorDb);
      expect(problems.some((p) => p.includes("rls_probe"))).toBe(true);
    } finally {
      await t.migratorDb.execute(sql`drop table rls_probe`);
    }
  });
});
