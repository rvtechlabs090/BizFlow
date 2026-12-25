// Permanent CI guard: every table with a tenant_id column must have RLS enabled AND forced, and
// carry the standard `tenant_isolation` policy (ALL commands, PERMISSIVE, PUBLIC, standard
// expression for USING and WITH CHECK); no other permissive policy may reach bizos_app.
// findRlsProblems (also behind `npm run db:rls-check`) is the single source of truth; this file
// proves it is clean on a fresh schema and that it catches each kind of breakage.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { Pool } from "pg";
import {
  enableTenantRls,
  findRlsProblems,
  rlsTables,
} from "@/modules/core/db/rls";
import { createTestDatabase, type TestDatabase } from "./helpers/db";

const STD =
  "tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid";

describe("RLS coverage", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  /** Independent enumeration via information_schema (cross-checks findRlsProblems' own query). */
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

  /**
   * Creates probe table `name` (id, tenant_id), applies `setup` statements, returns the problems
   * findRlsProblems reports for that table, and always drops the table.
   */
  async function probe(name: string, setup: SQL[]): Promise<string[]> {
    await t.migratorDb.execute(
      sql.raw(
        `create table "${name}" (id uuid primary key, tenant_id uuid not null)`,
      ),
    );
    try {
      for (const s of setup) await t.migratorDb.execute(s);
      const problems = await findRlsProblems(t.migratorDb);
      return problems.filter((p) => p.startsWith(`${name}:`));
    } finally {
      await t.migratorDb.execute(sql.raw(`drop table if exists "${name}"`));
    }
  }

  const enableAndForce = (name: string) => [
    sql.raw(`alter table "${name}" enable row level security`),
    sql.raw(`alter table "${name}" force row level security`),
  ];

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

  it("rlsTables lists exactly the tables that have a tenant_id column", async () => {
    expect([...rlsTables].sort()).toEqual(await tenantTables());
  });

  it("findRlsProblems reports nothing on the migrated schema", async () => {
    expect(await findRlsProblems(t.migratorDb)).toEqual([]);
  });

  it("a probe built exactly like a real tenant table (enableTenantRls) is only flagged as unlisted", async () => {
    const name = "rls_probe_ok";
    const problems = await probe(
      name,
      enableTenantRls(name)
        .split("--> statement-breakpoint")
        .map((s) => sql.raw(s)),
    );
    expect(problems).toEqual([`${name}: not listed in rlsTables`]);
  });

  it("flags a tenant_id table with no RLS at all", async () => {
    const problems = await probe("rls_probe_none", []);
    expect(problems).toEqual(
      expect.arrayContaining([
        "rls_probe_none: row level security not enabled",
        "rls_probe_none: row level security not forced",
        "rls_probe_none: missing tenant_isolation policy",
        "rls_probe_none: not listed in rlsTables",
      ]),
    );
  });

  it("flags RLS enabled but not forced", async () => {
    const n = "rls_probe_noforce";
    const problems = await probe(n, [
      sql.raw(`alter table "${n}" enable row level security`),
      sql.raw(
        `create policy tenant_isolation on "${n}" using (${STD}) with check (${STD})`,
      ),
    ]);
    expect(problems).toContain(`${n}: row level security not forced`);
    expect(problems).not.toContain(`${n}: row level security not enabled`);
  });

  it("flags tenant_isolation with USING (true)", async () => {
    const n = "rls_probe_true";
    const problems = await probe(n, [
      ...enableAndForce(n),
      sql.raw(
        `create policy tenant_isolation on "${n}" using (true) with check (${STD})`,
      ),
    ]);
    expect(problems).toContain(
      `${n}: tenant_isolation USING expression is not the standard tenant expression`,
    );
    expect(problems).not.toContain(
      `${n}: tenant_isolation WITH CHECK expression is not the standard tenant expression`,
    );
  });

  it("flags tenant_isolation with USING only (no WITH CHECK)", async () => {
    const n = "rls_probe_nocheck";
    const problems = await probe(n, [
      ...enableAndForce(n),
      sql.raw(`create policy tenant_isolation on "${n}" using (${STD})`),
    ]);
    expect(problems).toContain(
      `${n}: tenant_isolation has no WITH CHECK expression`,
    );
    expect(problems).not.toContain(
      `${n}: tenant_isolation USING expression is not the standard tenant expression`,
    );
  });

  it("flags tenant_isolation restricted to SELECT", async () => {
    const n = "rls_probe_select";
    const problems = await probe(n, [
      ...enableAndForce(n),
      sql.raw(
        `create policy tenant_isolation on "${n}" for select using (${STD})`,
      ),
    ]);
    expect(problems).toContain(
      `${n}: tenant_isolation must cover ALL commands (has SELECT)`,
    );
  });

  it("flags tenant_isolation that is RESTRICTIVE or not granted to PUBLIC", async () => {
    const n = "rls_probe_shape";
    const problems = await probe(n, [
      ...enableAndForce(n),
      sql.raw(
        `create policy tenant_isolation on "${n}" as restrictive to bizos_app using (${STD}) with check (${STD})`,
      ),
    ]);
    expect(problems).toContain(`${n}: tenant_isolation must be PERMISSIVE`);
    expect(problems).toContain(
      `${n}: tenant_isolation must apply to PUBLIC (has bizos_app)`,
    );
  });

  it("flags a view over a tenant table unless security_invoker=true; flags any matview", async () => {
    const run = (q: string) => t.migratorDb.execute(sql.raw(q));
    const mine = async () =>
      (await findRlsProblems(t.migratorDb)).filter((p) => p.startsWith("rls_probe_view") || p.startsWith("rls_probe_mv"));
    try {
      await run(`create view rls_probe_view as select id, tenant_id from branches`);
      expect(await mine()).toEqual(["rls_probe_view: view over a tenant table must set security_invoker=true"]);
      await run(`alter view rls_probe_view set (security_invoker = true)`);
      expect(await mine()).toEqual([]);
      await run(`create materialized view rls_probe_mv as select id, tenant_id from branches`);
      expect(await mine()).toEqual(["rls_probe_mv: materialized view over a tenant table cannot enforce RLS"]);
      // A view over a table without tenant_id is not a concern.
      await run(`drop materialized view rls_probe_mv`);
      await run(`create view rls_probe_view_plain as select id from plans`);
      expect(await mine()).toEqual([]);
    } finally {
      await run(`drop view if exists rls_probe_view_plain`);
      await run(`drop materialized view if exists rls_probe_mv`);
      await run(`drop view if exists rls_probe_view`);
    }
  });

  it("flags an extra permissive policy for bizos_app", async () => {
    const n = "rls_probe_extra";
    const problems = await probe(n, [
      ...enableAndForce(n),
      sql.raw(
        `create policy tenant_isolation on "${n}" using (${STD}) with check (${STD})`,
      ),
      sql.raw(
        `create policy leak on "${n}" for select to bizos_app using (true)`,
      ),
    ]);
    expect(problems).toEqual([
      `${n}: not listed in rlsTables`,
      `${n}: permissive policy leak reaches bizos_app (via bizos_app)`,
    ]);
  });

  it("flags a policy that is not an allowlisted definer policy, even when it only targets the migrator", async () => {
    const n = "rls_probe_stray";
    const problems = await probe(n, [
      ...enableAndForce(n),
      sql.raw(
        `create policy tenant_isolation on "${n}" using (${STD}) with check (${STD})`,
      ),
      sql.raw(
        `create policy stray_definer on "${n}" for select to bizos_migrator using (true)`,
      ),
    ]);
    expect(problems).toEqual([
      `${n}: not listed in rlsTables`,
      `${n}: unexpected policy stray_definer`,
    ]);
  });

  it("the allowlisted definer policies are exactly the two migrator-only SELECT policies", async () => {
    const r = await t.migratorDb.execute<{ relname: string; polname: string; polcmd: string }>(sql`
      select c.relname, p.polname, p.polcmd::text as polcmd
      from pg_policy p join pg_class c on c.oid = p.polrelid
      where p.polname <> 'tenant_isolation' order by 1, 2`);
    expect(r.rows).toEqual([
      { relname: "memberships", polname: "membership_lookup_definer", polcmd: "r" },
      { relname: "subscriptions", polname: "subscription_lookup_definer", polcmd: "r" },
    ]);
  });

  it("flags an extra permissive policy for PUBLIC, even on a table without tenant_id", async () => {
    const n = "rls_probe_public";
    await t.migratorDb.execute(
      sql.raw(`create table "${n}" (id uuid primary key)`),
    );
    try {
      await t.migratorDb.execute(
        sql.raw(`alter table "${n}" enable row level security`),
      );
      await t.migratorDb.execute(
        sql.raw(`create policy leak on "${n}" using (true)`),
      );
      const problems = (await findRlsProblems(t.migratorDb)).filter((p) =>
        p.startsWith(`${n}:`),
      );
      expect(problems).toEqual([
        `${n}: permissive policy leak reaches bizos_app (via PUBLIC)`,
      ]);
    } finally {
      await t.migratorDb.execute(sql.raw(`drop table if exists "${n}"`));
    }
  });

  // Needs a superuser connection (the migrator has no CREATEROLE). Set DATABASE_ADMIN_URL
  // (.env.example and CI do).
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  it.skipIf(!adminUrl)(
    "flags an extra permissive policy for a role that bizos_app inherits",
    async () => {
      const role = `bizos_probe_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
      const admin = new Pool({ connectionString: adminUrl, max: 1 });
      const n = "rls_probe_inherited";
      try {
        await admin.query(`create role "${role}" nologin`);
        await admin.query(`grant "${role}" to bizos_app`);
        const problems = await probe(n, [
          ...enableAndForce(n),
          sql.raw(
            `create policy tenant_isolation on "${n}" using (${STD}) with check (${STD})`,
          ),
          sql.raw(
            `create policy leak on "${n}" for select to "${role}" using (true)`,
          ),
        ]);
        expect(problems).toContain(
          `${n}: permissive policy leak reaches bizos_app (via ${role})`,
        );
      } finally {
        await admin.query(`drop role if exists "${role}"`);
        await admin.end();
      }
    },
  );
});
