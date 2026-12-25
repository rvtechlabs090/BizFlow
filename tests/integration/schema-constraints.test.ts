// Schema-level guarantees. Per ruling R10: FK/unique/check probes use the migrator handle (inside a
// tenant context, since FORCE RLS binds the owner too); privilege probes use the app handle.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { newId } from "@/lib/ids";
import {
  auditLogs,
  emailTokens,
  membershipRoles,
  memberships,
  modules,
  permissions,
  platformAuditLogs,
  rolePermissions,
  roles,
  sessions,
  tenants,
  users,
} from "@/modules/core/db/schema";
import {
  asTenant,
  createTestDatabase,
  pgCode,
  rejection,
  type TestDatabase,
} from "./helpers/db";

const FK_VIOLATION = "23503";
const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";
const INSUFFICIENT_PRIVILEGE = "42501";

describe("schema constraints", () => {
  let t: TestDatabase;
  const tenantA = newId();
  const tenantB = newId();
  const userA = newId();
  const roleA = newId();
  const roleB = newId();
  const membershipB = newId();

  beforeAll(async () => {
    t = await createTestDatabase();
    const db = t.migratorDb;
    await db.insert(tenants).values([
      { id: tenantA, name: "Tenant A", status: "active" },
      { id: tenantB, name: "Tenant B", status: "active" },
    ]);
    await db
      .insert(users)
      .values({ id: userA, email: "owner@a.test", name: "Owner A" });
    await db.insert(modules).values({ code: "core", name: "Core" });
    await db.insert(permissions).values({
      code: "core.role.manage",
      moduleCode: "core",
      description: "Manage roles",
      supportsScope: false,
    });
    await asTenant(db, tenantA, (tx) =>
      tx.insert(roles).values({
        id: roleA,
        tenantId: tenantA,
        key: "owner",
        name: "Owner",
        isSystem: true,
      }),
    );
    await asTenant(db, tenantB, async (tx) => {
      await tx.insert(roles).values({
        id: roleB,
        tenantId: tenantB,
        key: "owner",
        name: "Owner",
        isSystem: true,
      });
      await tx.insert(memberships).values({
        id: membershipB,
        tenantId: tenantB,
        userId: userA,
        status: "active",
      });
    });
  });
  afterAll(async () => {
    await t?.drop();
  });

  describe("audit_logs is insert-only for bizos_app", () => {
    beforeAll(async () => {
      await asTenant(t.appDb, tenantA, (tx) =>
        tx.insert(auditLogs).values({
          tenantId: tenantA,
          actorUserId: userA,
          action: "test.seed",
          entityType: "test",
        }),
      );
    });

    it("app can insert and read an audit row inside its tenant context", async () => {
      const rows = await asTenant(t.appDb, tenantA, (tx) =>
        tx.select().from(auditLogs),
      );
      expect(rows.map((r) => r.action)).toEqual(["test.seed"]);
    });

    it("UPDATE raises a permission error", async () => {
      const err = await rejection(
        asTenant(t.appDb, tenantA, (tx) =>
          tx.execute(sql`update audit_logs set action = 'tampered'`),
        ),
      );
      expect(pgCode(err)).toBe(INSUFFICIENT_PRIVILEGE);
    });

    it("DELETE raises a permission error", async () => {
      const err = await rejection(
        asTenant(t.appDb, tenantA, (tx) =>
          tx.execute(sql`delete from audit_logs`),
        ),
      );
      expect(pgCode(err)).toBe(INSUFFICIENT_PRIVILEGE);
    });

    it("TRUNCATE raises a permission error", async () => {
      const err = await rejection(t.appDb.execute(sql`truncate audit_logs`));
      expect(pgCode(err)).toBe(INSUFFICIENT_PRIVILEGE);
    });
  });

  describe("platform_audit_logs is global and insert-only for bizos_app", () => {
    it("app inserts and reads without tenant context", async () => {
      await t.appDb.insert(platformAuditLogs).values({
        actorUserId: userA,
        action: "tenant.suspend",
        entityType: "tenant",
        entityId: tenantA,
        after: { status: "suspended" },
        ip: "127.0.0.1",
      });
      const rows = await t.appDb.select().from(platformAuditLogs);
      expect(rows.map((r) => r.action)).toEqual(["tenant.suspend"]);
    });

    it("UPDATE, DELETE and TRUNCATE raise permission errors", async () => {
      for (const stmt of [
        sql`update platform_audit_logs set action = 'tampered'`,
        sql`delete from platform_audit_logs`,
        sql`truncate platform_audit_logs`,
      ]) {
        expect(pgCode(await rejection(t.appDb.execute(stmt)))).toBe(
          INSUFFICIENT_PRIVILEGE,
        );
      }
    });
  });

  it("role_permissions cannot reference another tenant's role (composite FK)", async () => {
    const err = await rejection(
      asTenant(t.migratorDb, tenantB, (tx) =>
        tx.insert(rolePermissions).values({
          tenantId: tenantB,
          roleId: roleA,
          permissionCode: "core.role.manage",
          scope: "all",
        }),
      ),
    );
    expect(pgCode(err)).toBe(FK_VIOLATION);
  });

  it("role_permissions accepts its own tenant's role", async () => {
    await asTenant(t.migratorDb, tenantB, (tx) =>
      tx.insert(rolePermissions).values({
        tenantId: tenantB,
        roleId: roleB,
        permissionCode: "core.role.manage",
        scope: "all",
      }),
    );
  });

  it("role_permissions rejects an unknown permission code", async () => {
    const err = await rejection(
      asTenant(t.migratorDb, tenantA, (tx) =>
        tx.insert(rolePermissions).values({
          tenantId: tenantA,
          roleId: roleA,
          permissionCode: "core.nope.nope",
          scope: "all",
        }),
      ),
    );
    expect(pgCode(err)).toBe(FK_VIOLATION);
  });

  it("role_permissions.scope is restricted to own/department/branch/all", async () => {
    const err = await rejection(
      asTenant(t.migratorDb, tenantA, (tx) =>
        tx.execute(sql`insert into role_permissions (tenant_id, role_id, permission_code, scope)
                       values (${tenantA}, ${roleA}, 'core.role.manage', 'everything')`),
      ),
    );
    expect(pgCode(err)).toBe(CHECK_VIOLATION);
  });

  it("membership_roles cannot pair a membership with another tenant's role", async () => {
    const err = await rejection(
      asTenant(t.migratorDb, tenantB, (tx) =>
        tx.insert(membershipRoles).values({
          tenantId: tenantB,
          membershipId: membershipB,
          roleId: roleA,
        }),
      ),
    );
    expect(pgCode(err)).toBe(FK_VIOLATION);
  });

  it("membership_roles accepts its own tenant's membership and role (positive control)", async () => {
    await asTenant(t.migratorDb, tenantB, (tx) =>
      tx
        .insert(membershipRoles)
        .values({
          tenantId: tenantB,
          membershipId: membershipB,
          roleId: roleB,
        }),
    );
    const rows = await asTenant(t.migratorDb, tenantB, (tx) =>
      tx.select().from(membershipRoles),
    );
    expect(rows.map((r) => [r.membershipId, r.roleId])).toEqual([
      [membershipB, roleB],
    ]);
  });

  it("users.email is unique case-insensitively", async () => {
    await t.migratorDb
      .insert(users)
      .values({ email: "Case@Example.test", name: "One" });
    const err = await rejection(
      t.migratorDb
        .insert(users)
        .values({ email: "case@example.TEST", name: "Two" }),
    );
    expect(pgCode(err)).toBe(UNIQUE_VIOLATION);
  });

  it("a user has at most one membership per tenant", async () => {
    const err = await rejection(
      asTenant(t.migratorDb, tenantB, (tx) =>
        tx
          .insert(memberships)
          .values({ tenantId: tenantB, userId: userA, status: "invited" }),
      ),
    );
    expect(pgCode(err)).toBe(UNIQUE_VIOLATION);
  });

  it("email_tokens.purpose accepts verify/reset only", async () => {
    await t.migratorDb.insert(emailTokens).values({
      userId: userA,
      purpose: "verify",
      tokenHash: "h-verify",
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const err = await rejection(
      t.migratorDb
        .execute(sql`insert into email_tokens (id, user_id, purpose, token_hash, expires_at)
                               values (${newId()}, ${userA}, 'invite', 'h-invite', now())`),
    );
    expect(pgCode(err)).toBe(CHECK_VIOLATION);
  });

  it("sessions.kind defaults to 'tenant' and rejects other values", async () => {
    const [row] = await t.migratorDb
      .insert(sessions)
      .values({
        userId: userA,
        tokenHash: "s-1",
        expiresAt: new Date(Date.now() + 3_600_000),
      })
      .returning();
    expect(row?.kind).toBe("tenant");
    const err = await rejection(
      t.migratorDb
        .execute(sql`insert into sessions (id, user_id, token_hash, expires_at, kind)
                               values (${newId()}, ${userA}, 's-2', now(), 'bogus')`),
    );
    expect(pgCode(err)).toBe(CHECK_VIOLATION);
  });

  it("every table in public is owned by bizos_migrator", async () => {
    const r = await t.migratorDb.execute<{
      tablename: string;
      tableowner: string;
    }>(
      sql`select tablename, tableowner from pg_tables where schemaname = 'public' and tableowner <> 'bizos_migrator'`,
    );
    expect(r.rows).toEqual([]);
  });
});
