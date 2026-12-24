import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import type { Tx } from "../../db/client";
import {
  branches,
  modules,
  planModules,
  plans,
  subscriptions,
  tenantModules,
  tenantProfiles,
  tenants,
} from "../../db/schema";

export type ProfileRow = {
  name: string;
  country: string;
  currency: string;
  timezone: string;
  legalName: string | null;
  brn: string | null;
  address: string | null;
  phone: string | null;
  epfRegNo: string | null;
  etfRegNo: string | null;
  taxRef: string | null;
  fiscalYearStart: number;
  updatedAt: Date;
};

/** Tenant-scoped (RLS) reads/writes: call inside `withTenant`. `tenants` is global; filtered by id explicitly. */
export async function findProfile(
  tx: Tx,
  tenantId: string,
): Promise<ProfileRow | undefined> {
  const [r] = await tx
    .select({
      name: tenants.name,
      country: tenants.country,
      currency: tenants.currency,
      timezone: tenants.timezone,
      tenantUpdatedAt: tenants.updatedAt,
      legalName: tenantProfiles.legalName,
      brn: tenantProfiles.brn,
      address: tenantProfiles.address,
      phone: tenantProfiles.phone,
      epfRegNo: tenantProfiles.epfRegNo,
      etfRegNo: tenantProfiles.etfRegNo,
      taxRef: tenantProfiles.taxRef,
      fiscalYearStart: tenantProfiles.fiscalYearStart,
      profileUpdatedAt: tenantProfiles.updatedAt,
    })
    .from(tenants)
    .innerJoin(tenantProfiles, eq(tenantProfiles.tenantId, tenants.id))
    .where(eq(tenants.id, tenantId));
  if (!r) return undefined;
  const { tenantUpdatedAt, profileUpdatedAt, ...rest } = r;
  return {
    ...rest,
    updatedAt:
      tenantUpdatedAt > profileUpdatedAt ? tenantUpdatedAt : profileUpdatedAt,
  };
}

export async function updateTenantRow(
  tx: Tx,
  tenantId: string,
  patch: {
    name?: string;
    country?: string;
    currency?: string;
    timezone?: string;
  },
): Promise<void> {
  await tx
    .update(tenants)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(tenants.id, tenantId));
}

export async function updateProfileRow(
  tx: Tx,
  tenantId: string,
  patch: Partial<typeof tenantProfiles.$inferInsert>,
): Promise<void> {
  await tx
    .update(tenantProfiles)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(tenantProfiles.tenantId, tenantId));
}

/** Serializes writers of one kind per tenant for the rest of the transaction. */
export async function lockTenantScope(
  tx: Tx,
  scope: string,
  tenantId: string,
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`${scope}:${tenantId}`}, 0))`,
  );
}

// ---- modules ----

export async function listCatalogModules(tx: Tx) {
  return tx
    .select({
      code: modules.code,
      name: modules.name,
      dependsOn: modules.dependsOn,
    })
    .from(modules)
    .orderBy(asc(modules.code));
}

export async function listTenantModuleRows(tx: Tx) {
  return tx
    .select({ code: tenantModules.moduleCode, enabled: tenantModules.enabled })
    .from(tenantModules);
}

/** Current plan of the tenant (latest subscription) with its module codes and limits. */
export async function findCurrentPlan(tx: Tx) {
  const [sub] = await tx
    .select({ planId: subscriptions.planId })
    .from(subscriptions)
    .orderBy(desc(subscriptions.createdAt), desc(subscriptions.id))
    .limit(1);
  if (!sub) return undefined;
  const [plan] = await tx
    .select({ id: plans.id, maxBranches: plans.maxBranches })
    .from(plans)
    .where(eq(plans.id, sub.planId));
  if (!plan) return undefined;
  const mods = await tx
    .select({ code: planModules.moduleCode })
    .from(planModules)
    .where(eq(planModules.planId, plan.id));
  return {
    maxBranches: plan.maxBranches,
    moduleCodes: mods.map((m) => m.code),
  };
}

export async function upsertTenantModule(
  tx: Tx,
  tenantId: string,
  code: string,
  enabled: boolean,
): Promise<void> {
  const now = new Date();
  await tx
    .insert(tenantModules)
    .values({
      tenantId,
      moduleCode: code,
      enabled,
      enabledAt: enabled ? now : null,
    })
    .onConflictDoUpdate({
      target: [tenantModules.tenantId, tenantModules.moduleCode],
      set: { enabled, enabledAt: enabled ? now : null, updatedAt: now },
    });
}

// ---- branches ----

export type BranchRow = typeof branches.$inferSelect;

export async function listBranchRows(tx: Tx): Promise<BranchRow[]> {
  return tx
    .select()
    .from(branches)
    .orderBy(desc(branches.isHeadOffice), asc(branches.name), asc(branches.id));
}

export async function findBranch(
  tx: Tx,
  id: string,
): Promise<BranchRow | undefined> {
  const [r] = await tx.select().from(branches).where(eq(branches.id, id));
  return r;
}

export async function countBranches(tx: Tx): Promise<number> {
  const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(branches);
  return r?.n ?? 0;
}

/** Case-insensitive name lookup, optionally excluding one branch. */
export async function branchNameTaken(
  tx: Tx,
  name: string,
  exceptId?: string,
): Promise<boolean> {
  const cond = exceptId
    ? and(
        sql`lower(${branches.name}) = lower(${name})`,
        ne(branches.id, exceptId),
      )
    : sql`lower(${branches.name}) = lower(${name})`;
  const rows = await tx
    .select({ id: branches.id })
    .from(branches)
    .where(cond)
    .limit(1);
  return rows.length > 0;
}

export async function insertBranch(
  tx: Tx,
  row: {
    tenantId: string;
    name: string;
    address: string | null;
    isHeadOffice: boolean;
  },
): Promise<BranchRow> {
  const [r] = await tx.insert(branches).values(row).returning();
  return r!;
}

export async function updateBranchRow(
  tx: Tx,
  id: string,
  patch: Partial<Pick<BranchRow, "name" | "address" | "isHeadOffice">>,
): Promise<BranchRow> {
  const [r] = await tx
    .update(branches)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(branches.id, id))
    .returning();
  return r!;
}

export async function clearHeadOffice(
  tx: Tx,
  exceptId?: string,
): Promise<void> {
  await tx
    .update(branches)
    .set({ isHeadOffice: false, updatedAt: new Date() })
    .where(
      exceptId
        ? and(eq(branches.isHeadOffice, true), ne(branches.id, exceptId))
        : eq(branches.isHeadOffice, true),
    );
}
