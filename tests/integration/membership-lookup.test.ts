// Ruling R2: login has no tenant context, so it lists a user's memberships through the
// SECURITY DEFINER function list_user_memberships, while plain reads of memberships stay blocked.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { memberships, tenants, users } from "@/modules/core/db/schema";
import { asTenant, createTestDatabase, type TestDatabase } from "./helpers/db";

type Row = {
  membership_id: string;
  tenant_id: string;
  tenant_name: string;
  tenant_status: string;
  status: string;
};

describe("list_user_memberships", () => {
  let t: TestDatabase;
  const tenantA = newId();
  const tenantB = newId();
  const tenantC = newId();
  const user = newId();
  const other = newId();
  const mA = newId();
  const mB = newId();

  beforeAll(async () => {
    t = await createTestDatabase();
    const db = t.migratorDb;
    await db.insert(tenants).values([
      { id: tenantA, name: "Alpha", status: "active" },
      { id: tenantB, name: "Beta", status: "suspended" },
      { id: tenantC, name: "Gamma", status: "active" },
    ]);
    await db.insert(users).values([
      { id: user, email: "multi@x.test", name: "Multi" },
      { id: other, email: "other@x.test", name: "Other" },
    ]);
    await asTenant(db, tenantA, (tx) =>
      tx.insert(memberships).values([
        { id: mA, tenantId: tenantA, userId: user, status: "active" },
        { tenantId: tenantA, userId: other, status: "active" },
      ]),
    );
    await asTenant(db, tenantB, (tx) =>
      tx
        .insert(memberships)
        .values({ id: mB, tenantId: tenantB, userId: user, status: "invited" }),
    );
    await asTenant(db, tenantC, (tx) =>
      tx
        .insert(memberships)
        .values({ tenantId: tenantC, userId: user, status: "disabled" }),
    );
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("as bizos_app with no tenant context, returns the user's non-disabled memberships across tenants", async () => {
    const r = await t.appDb.execute<Row>(
      sql`select * from list_user_memberships(${user}) order by tenant_name`,
    );
    expect(r.rows).toEqual([
      {
        membership_id: mA,
        tenant_id: tenantA,
        tenant_name: "Alpha",
        tenant_status: "active",
        status: "active",
      },
      {
        membership_id: mB,
        tenant_id: tenantB,
        tenant_name: "Beta",
        tenant_status: "suspended",
        status: "invited",
      },
    ]);
  });

  it("a plain select on memberships still returns zero rows without tenant context", async () => {
    const r = await t.appDb.execute(sql`select * from memberships`);
    expect(r.rows).toEqual([]);
  });

  it("is SECURITY DEFINER, STABLE, with a pinned search_path, and not executable by PUBLIC", async () => {
    const r = await t.migratorDb.execute<{
      prosecdef: boolean;
      provolatile: string;
      proconfig: string[] | null;
      owner: string;
      public_exec: boolean;
      app_exec: boolean;
    }>(sql`
      select p.prosecdef, p.provolatile, p.proconfig, pg_get_userbyid(p.proowner) as owner,
        exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_exec,
        has_function_privilege('bizos_app', p.oid, 'EXECUTE') as app_exec
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'list_user_memberships'`);
    expect(r.rows).toEqual([
      {
        prosecdef: true,
        provolatile: "s",
        proconfig: ["search_path=pg_catalog, public"],
        owner: "bizos_migrator",
        public_exec: false,
        app_exec: true,
      },
    ]);
  });
});
