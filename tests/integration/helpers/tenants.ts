import { newId } from "@/lib/ids";
import type { Db } from "@/modules/core/db/client";
import {
  branches,
  modules,
  plans,
  tenants,
  users,
} from "@/modules/core/db/schema";
import { setTenantContext } from "@/modules/core/tenancy/withTenant";

export interface TenantFixture {
  tenantId: string;
  userId: string;
  branchId: string;
}
export interface TwoTenants {
  a: TenantFixture;
  b: TenantFixture;
  planId: string;
  moduleCode: string;
}

/**
 * Seeds two active tenants, one user each, a global module and plan, and one branch per tenant.
 * Pass the migrator handle. FORCE ROW LEVEL SECURITY binds the table owner too, so the tenant-owned
 * rows (branches) are written with `app.tenant_id` set per tenant; global tables need no context.
 */
export async function seedTwoTenants(db: Db): Promise<TwoTenants> {
  const planId = newId();
  const moduleCode = "core";
  const mk = (): TenantFixture => ({
    tenantId: newId(),
    userId: newId(),
    branchId: newId(),
  });
  const a = mk();
  const b = mk();
  await db.insert(modules).values({ code: moduleCode, name: "Core" });
  await db.insert(plans).values({ id: planId, code: "starter", name: "Starter" });
  for (const [label, f] of [
    ["a", a],
    ["b", b],
  ] as const) {
    await db.insert(tenants).values({
      id: f.tenantId,
      name: `Tenant ${label.toUpperCase()}`,
      status: "active",
    });
    await db.insert(users).values({
      id: f.userId,
      email: `owner@${label}.test`,
      name: `Owner ${label.toUpperCase()}`,
    });
    await db.transaction(async (tx) => {
      await setTenantContext(tx, f.tenantId);
      await tx.insert(branches).values({
        id: f.branchId,
        tenantId: f.tenantId,
        name: `HQ ${label.toUpperCase()}`,
      });
    });
  }
  return { a, b, planId, moduleCode };
}
