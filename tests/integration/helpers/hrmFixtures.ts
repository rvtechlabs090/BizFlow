import { newId } from "@/lib/ids";
import { memberships } from "@/modules/core/db/schema";
import type { RequestContext, Scope } from "@/modules/core/tenancy/context";
import { departments, designations, employees } from "@/modules/hrm/db/schema";
import { asTenant, type TestDatabase } from "./db";
import { mkUser } from "./membersFixture";

/** Inserts a department (migrator handle) and returns its id. */
export async function mkDepartment(
  t: TestDatabase,
  tenantId: string,
  over: Partial<typeof departments.$inferInsert> = {},
): Promise<string> {
  const id = over.id ?? newId();
  await asTenant(t.migratorDb, tenantId, (tx) =>
    tx.insert(departments).values({ id, tenantId, name: `Dept ${id}`, ...over }),
  );
  return id;
}

/** Inserts a designation (migrator handle) and returns its id. */
export async function mkDesignation(
  t: TestDatabase,
  tenantId: string,
  over: Partial<typeof designations.$inferInsert> = {},
): Promise<string> {
  const id = over.id ?? newId();
  await asTenant(t.migratorDb, tenantId, (tx) =>
    tx.insert(designations).values({ id, tenantId, title: `Title ${id}`, ...over }),
  );
  return id;
}

/** Inserts an employee (migrator handle, bypassing the service) and returns its id. */
export async function mkEmployee(
  t: TestDatabase,
  tenantId: string,
  over: Partial<typeof employees.$inferInsert> = {},
): Promise<string> {
  const id = over.id ?? newId();
  await asTenant(t.migratorDb, tenantId, (tx) =>
    tx.insert(employees).values({
      id,
      tenantId,
      employeeNo: `T-${id}`,
      firstName: "Test",
      lastName: "Employee",
      fullName: "Test Employee",
      employmentType: "permanent",
      joinedOn: "2026-01-01",
      ...over,
    }),
  );
  return id;
}

export type HrmGrants = Record<string, Scope> | readonly string[];

/**
 * A RequestContext with the hrm module enabled and exactly `grants` (a code list means scope `all`,
 * a record gives per-code scopes). A real user + membership back it so audit FKs hold. `departmentIds`
 * / `employeeId` are set directly (the real enricher arrives in Task 6).
 */
export async function ctxWithHrm(
  t: TestDatabase,
  tenantId: string,
  grants: HrmGrants,
  over: { employeeId?: string; departmentIds?: readonly string[]; branchIds?: readonly string[] } = {},
): Promise<RequestContext> {
  const userId = await mkUser(t, "hrm");
  const membershipId = newId();
  await asTenant(t.migratorDb, tenantId, (tx) =>
    tx.insert(memberships).values({ id: membershipId, tenantId, userId, status: "active" }),
  );
  const entries: [string, Scope][] = Array.isArray(grants)
    ? (grants as readonly string[]).map((c) => [c, "all"] as [string, Scope])
    : Object.entries(grants as Record<string, Scope>);
  return {
    tenantId,
    userId,
    membershipId,
    permissions: new Map(entries),
    enabledModules: new Set(["core", "hrm"]),
    actingAsSupport: false,
    requestId: "req-hrm-test",
    ip: "10.9.9.9",
    ...over,
  };
}
