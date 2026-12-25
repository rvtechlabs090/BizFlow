import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/errors";
import type { Db, Tx } from "../db/client";
import { recordAudit } from "../audit/audit";
import { roleTemplates } from "../authz/roleTemplates";
import { checkThrottle, type ThrottleLimit } from "../auth/throttle";
import { setTenantContext } from "./withTenant";
import {
  findActivePlan,
  findUserStatus,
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
  /** After owner membership and trial subscription. */
  afterMemberships?: (tx: Tx) => void | Promise<void>;
  /** After tenant_modules, immediately before the audit row. */
  beforeAudit?: (tx: Tx) => void | Promise<void>;
};

const MAX_SLUG_ATTEMPTS = 3;

function isSlugViolation(err: unknown): boolean {
  const e = err as
    | { code?: unknown; constraint?: unknown; cause?: { code?: unknown; constraint?: unknown } }
    | undefined;
  const code = e?.cause?.code ?? e?.code;
  const constraint = e?.cause?.constraint ?? e?.constraint;
  return code === "23505" && constraint === "tenants_slug_unique";
}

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

async function uniqueSlug(tx: Tx, name: string, forceSuffix: boolean): Promise<string> {
  const base = slugify(name);
  let slug = forceSuffix ? `${base}-${randomBytes(3).toString("hex")}` : base;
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
  // The slug check-then-insert is not atomic; a concurrent creation of the same base name can
  // win the unique index. The loser rolls back cleanly and is retried with a fresh random suffix.
  for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt++) {
    try {
      return await provisionOnce(db, input, hooks, attempt > 0);
    } catch (err) {
      if (!isSlugViolation(err)) throw err;
    }
  }
  throw new ConflictError("SLUG_TAKEN", "Could not allocate a unique business slug");
}

async function provisionOnce(
  db: Db,
  input: ProvisionInput,
  hooks: ProvisionHooks | undefined,
  forceSuffix: boolean,
): Promise<{ tenantId: string; membershipId: string }> {
  const parsed = nameSchema.safeParse(input.name);
  if (!parsed.success) {
    throw new ValidationError({
      name: ["Business name must be 2-120 characters"],
    });
  }
  const name = parsed.data;

  return db.transaction(async (tx) => {
    // Owner must exist and be active (email verification is the caller's concern, not checked here).
    const ownerStatus = await findUserStatus(tx, input.ownerUserId);
    if (!ownerStatus) throw new NotFoundError("User not found");
    if (ownerStatus !== "active") {
      throw new ForbiddenError("USER_NOT_ACTIVE", "User is not active");
    }
    const plan = await findActivePlan(tx, input.planCode);
    if (!plan) throw new NotFoundError("Plan not found");

    const tenantId = await insertTenant(tx, {
      name,
      slug: await uniqueSlug(tx, name, forceSuffix),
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
    await hooks?.afterMemberships?.(tx);
    await insertTenantModules(
      tx,
      tenantId,
      [...new Set(["core", ...plan.moduleCodes])],
    );
    await hooks?.beforeAudit?.(tx);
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

export const CREATE_BUSINESS_LIMIT = { max: 5, windowSec: 24 * 3600 } satisfies ThrottleLimit;

/**
 * Onboarding entry point: provisions a business for `userId` on the starter plan. Throttled per
 * user (5 per 24 h, RateLimitedError) so one account cannot mass-create tenants and trials.
 */
export async function createBusiness(
  db: Db,
  input: { userId: string; name: string; ip: string; requestId?: string },
): Promise<{ tenantId: string; membershipId: string }> {
  await checkThrottle(db, `createbiz:user:${input.userId}`, CREATE_BUSINESS_LIMIT);
  return provisionTenant(db, {
    name: input.name,
    ownerUserId: input.userId,
    planCode: "starter",
    ip: input.ip,
    requestId: input.requestId,
  });
}
