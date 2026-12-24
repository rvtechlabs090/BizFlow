import { randomBytes } from "node:crypto";
import { z } from "zod";
import { NotFoundError, ValidationError } from "@/lib/errors";
import type { Db, Tx } from "../db/client";
import { recordAudit } from "../audit/audit";
import { roleTemplates } from "../authz/roleTemplates";
import { setTenantContext } from "./withTenant";
import {
  findActivePlan,
  insertHeadOffice,
  insertOwnerMembership,
  insertRole,
  insertTenant,
  insertTenantModules,
  insertTenantProfile,
  insertTrialSubscription,
  slugExists,
} from "./repo/provisioningRepo";

export type ProvisionInput = {
  name: string;
  ownerUserId: string;
  planCode: string;
  ip: string;
  requestId?: string;
};

/** TEST-ONLY failure-injection points; never pass these in production code. */
export type ProvisionHooks = {
  afterRoles?: (tx: Tx) => void | Promise<void>;
};

const TRIAL_DAYS = 14;
const nameSchema = z.string().trim().min(2).max(120);

function slugify(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (base || "business").slice(0, 60).replace(/-+$/g, "");
}

async function uniqueSlug(tx: Tx, name: string): Promise<string> {
  const base = slugify(name);
  let slug = base;
  while (await slugExists(tx, slug)) {
    slug = `${base}-${randomBytes(3).toString("hex")}`;
  }
  return slug;
}

/**
 * Creates a tenant and everything it needs in ONE transaction: tenant, profile, head-office
 * branch, per-tenant copies of the role templates, owner membership, trial subscription,
 * tenant_modules (the plan's modules, always incl. `core`) and a `tenant.provisioned` audit row.
 * Tenant-owned writes need the tenant context (FORCE RLS), set right after the tenant insert.
 */
export async function provisionTenant(
  db: Db,
  input: ProvisionInput,
  hooks?: ProvisionHooks,
): Promise<{ tenantId: string; membershipId: string }> {
  const parsed = nameSchema.safeParse(input.name);
  if (!parsed.success) {
    throw new ValidationError({
      name: ["Business name must be 2-120 characters"],
    });
  }
  const name = parsed.data;

  return db.transaction(async (tx) => {
    const plan = await findActivePlan(tx, input.planCode);
    if (!plan) throw new NotFoundError("Plan not found");

    const tenantId = await insertTenant(tx, {
      name,
      slug: await uniqueSlug(tx, name),
    });
    await setTenantContext(tx, tenantId);

    await insertTenantProfile(tx, tenantId, name);
    await insertHeadOffice(tx, tenantId);

    let ownerRoleId = "";
    for (const tpl of roleTemplates) {
      const id = await insertRole(tx, tenantId, tpl);
      if (tpl.key === "owner") ownerRoleId = id;
    }
    await hooks?.afterRoles?.(tx);

    const membershipId = await insertOwnerMembership(
      tx,
      tenantId,
      input.ownerUserId,
      ownerRoleId,
    );
    await insertTrialSubscription(
      tx,
      tenantId,
      plan.id,
      new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000),
    );
    await insertTenantModules(
      tx,
      tenantId,
      [...new Set(["core", ...plan.moduleCodes])],
    );
    await recordAudit(
      tx,
      {
        tenantId,
        userId: input.ownerUserId,
        ip: input.ip,
        requestId: input.requestId ?? "",
        actingAsSupport: false,
      },
      {
        action: "tenant.provisioned",
        entityType: "tenant",
        entityId: tenantId,
        after: { name, planCode: input.planCode },
      },
    );
    return { tenantId, membershipId };
  });
}

/** Onboarding entry point: provisions a business for `userId` on the starter plan. */
export async function createBusiness(
  db: Db,
  input: { userId: string; name: string; ip: string; requestId?: string },
): Promise<{ tenantId: string; membershipId: string }> {
  return provisionTenant(db, {
    name: input.name,
    ownerUserId: input.userId,
    planCode: "starter",
    ip: input.ip,
    requestId: input.requestId,
  });
}
