import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { createTestDatabase, rejection, type TestDatabase } from "./helpers/db";

const ALLOWED = ["list_user_memberships", "platform_tenant_stats"];

describe("SECURITY DEFINER function hygiene", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("every SECURITY DEFINER function in public is allowlisted, pinned and app-only", async () => {
    const r = await t.migratorDb.execute<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[] | null;
      public_exec: boolean;
      app_exec: boolean;
    }>(sql`
      select p.proname, p.prosecdef, p.proconfig,
        exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_exec,
        has_function_privilege('bizos_app', p.oid, 'EXECUTE') as app_exec
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prosecdef order by 1`);
    expect(r.rows.map((x) => x.proname)).toEqual(ALLOWED);
    for (const f of r.rows) {
      expect(f.prosecdef).toBe(true);
      expect(f.proconfig, f.proname).toContain("search_path=pg_catalog, public");
      expect(f.public_exec, `${f.proname} PUBLIC EXECUTE`).toBe(false);
      expect(f.app_exec, `${f.proname} app EXECUTE`).toBe(true);
    }
  });

  it("platform_tenant_stats rejects more than 100 ids", async () => {
    const ids = Array.from({ length: 101 }, () => newId());
    const list = sql.join(ids.map((i) => sql`${i}`), sql`, `);
    await rejection(t.appDb.execute(sql`select * from platform_tenant_stats(array[${list}]::uuid[])`));
    const ok = Array.from({ length: 100 }, () => newId());
    const l2 = sql.join(ok.map((i) => sql`${i}`), sql`, `);
    const r = await t.appDb.execute(sql`select * from platform_tenant_stats(array[${l2}]::uuid[])`);
    expect(r.rows).toEqual([]);
  });
});
