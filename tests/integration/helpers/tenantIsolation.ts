import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Db, Tx } from "@/modules/core/db/client";
import { withTenant } from "@/modules/core/tenancy/withTenant";
import { pgCode, rejection } from "./db";
import type { TenantFixture } from "./tenants";

const INSUFFICIENT_PRIVILEGE = "42501";

export interface TenantIsolationSpec {
  /** SQL table name (snake_case), e.g. "branches". */
  table: string;
  /** App-role handle (`bizos_app`); the helper runs everything through it. */
  db: () => Db;
  /** The two seeded tenants (see `seedTwoTenants`); read lazily because they exist only after `beforeAll`. */
  tenants: () => { a: TenantFixture; b: TenantFixture };
  /**
   * Inserts ONE row owned by `who.tenantId` using `tx`, creating any same-tenant parent rows it
   * needs. Must be callable repeatedly for different tenants (use random values for unique columns).
   */
  insertFor: (tx: Tx, who: TenantFixture) => Promise<unknown>;
  /** Selects every visible row of the table; each row must expose `tenantId`. */
  selectAll: (tx: Tx | Db) => Promise<{ tenantId: string }[]>;
  /** Set for insert-only tables (audit_logs): UPDATE/DELETE are revoked, so those probes are skipped. */
  insertOnly?: boolean;
}

/**
 * Registers the standard cross-tenant isolation suite for one tenant-owned table. Call it inside a
 * `describe` whose `beforeAll` creates the test database and seeds two tenants; call it once for
 * EVERY new tenant table added in later phases. It checks, through the `bizos_app` role:
 *  - each tenant sees only its own rows; no context sees none
 *  - INSERT with another tenant's id is rejected (WITH CHECK)
 *  - UPDATE cannot move a row to another tenant (WITH CHECK) and cannot touch another tenant's rows
 *  - DELETE cannot remove another tenant's rows (rowcount 0)
 */
export function describeTenantIsolation(spec: TenantIsolationSpec): void {
  const { table, db, tenants, insertFor, selectAll, insertOnly } = spec;
  const ident = sql.identifier(table);

  describe(`tenant isolation: ${table}`, () => {
    it("each tenant sees only its own rows; no context sees none", async () => {
      const { a, b } = tenants();
      await withTenant(a.tenantId, (tx) => insertFor(tx, a), db());
      await withTenant(b.tenantId, (tx) => insertFor(tx, b), db());

      const rowsA = await withTenant(a.tenantId, (tx) => selectAll(tx), db());
      const rowsB = await withTenant(b.tenantId, (tx) => selectAll(tx), db());
      expect(rowsA.length).toBeGreaterThan(0);
      expect(rowsB.length).toBeGreaterThan(0);
      expect(rowsA.every((r) => r.tenantId === a.tenantId)).toBe(true);
      expect(rowsB.every((r) => r.tenantId === b.tenantId)).toBe(true);
      expect(await selectAll(db())).toEqual([]);
    });

    it("INSERT carrying another tenant's id is rejected", async () => {
      const { a, b } = tenants();
      const err = await rejection(
        withTenant(a.tenantId, (tx) => insertFor(tx, b), db()),
      );
      expect(pgCode(err)).toBe(INSUFFICIENT_PRIVILEGE);
    });

    if (insertOnly) return;

    it("UPDATE cannot move a row to another tenant", async () => {
      const { a, b } = tenants();
      const err = await rejection(
        withTenant(
          a.tenantId,
          (tx) =>
            tx.execute(
              sql`update ${ident} set tenant_id = ${b.tenantId}::uuid where tenant_id = ${a.tenantId}::uuid`,
            ),
          db(),
        ),
      );
      expect(pgCode(err)).toBe(INSUFFICIENT_PRIVILEGE);
      const rowsA = await withTenant(a.tenantId, (tx) => selectAll(tx), db());
      expect(rowsA.every((r) => r.tenantId === a.tenantId)).toBe(true);
    });

    it("UPDATE and DELETE cannot touch another tenant's rows (rowcount 0)", async () => {
      const { a, b } = tenants();
      const before = await withTenant(b.tenantId, (tx) => selectAll(tx), db());
      const { upd, del } = await withTenant(
        a.tenantId,
        async (tx) => {
          const upd = await tx.execute(
            sql`update ${ident} set tenant_id = tenant_id where tenant_id = ${b.tenantId}::uuid`,
          );
          const del = await tx.execute(
            sql`delete from ${ident} where tenant_id = ${b.tenantId}::uuid`,
          );
          return { upd: upd.rowCount, del: del.rowCount };
        },
        db(),
      );
      expect(upd).toBe(0);
      expect(del).toBe(0);
      const after = await withTenant(b.tenantId, (tx) => selectAll(tx), db());
      expect(after.length).toBe(before.length);
    });
  });
}
