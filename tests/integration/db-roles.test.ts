import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDatabase, type TestDatabase } from "./helpers/db";

describe("database roles", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("bizos_app has neither BYPASSRLS nor superuser", async () => {
    const r = await t.migratorDb.execute<{ rolbypassrls: boolean; rolsuper: boolean }>(
      sql`select rolbypassrls, rolsuper from pg_roles where rolname = 'bizos_app'`,
    );
    expect(r.rows).toEqual([{ rolbypassrls: false, rolsuper: false }]);
  });

  it("bizos_app cannot CREATE TABLE", async () => {
    const err = await t.appDb.execute(sql`create table app_made (id int)`).catch((e) => e);
    // Drizzle wraps the driver error; the Postgres message is on `cause`.
    expect(String((err as Error).cause ?? err)).toMatch(/permission denied/);
  });

  it("bizos_migrator can CREATE TABLE, and bizos_app gets DML on it via default privileges", async () => {
    await t.migratorDb.execute(sql`create table migrator_made (id int)`);
    await t.appDb.execute(sql`insert into migrator_made (id) values (1)`);
    const r = await t.appDb.execute<{ id: number }>(sql`select id from migrator_made`);
    expect(r.rows).toEqual([{ id: 1 }]);
  });

  it("extensions are installed by the first migration", async () => {
    const r = await t.migratorDb.execute<{ extname: string }>(
      sql`select extname from pg_extension where extname in ('citext','btree_gist') order by 1`,
    );
    expect(r.rows.map((x) => x.extname)).toEqual(["btree_gist", "citext"]);
  });
});
