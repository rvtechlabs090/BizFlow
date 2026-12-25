import { z } from "zod";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/errors";
import {
  assertModule,
  assertPermission,
  getAppDb,
  recordAudit,
  withTenant,
  type Db,
  type RequestContext,
  type Tx,
} from "@/modules/core";
import {
  deletePolicyRow,
  findLeaveTypeRow,
  findPolicyByRule,
  findPolicyRow,
  insertLeaveTypeRow,
  insertPolicyRow,
  leaveTypeCodeTaken,
  listLeaveTypeRows,
  listPolicyRows,
  updateLeaveTypeRow,
  updatePolicyDays,
  type LeavePolicyRow,
  type LeaveTypeRow,
} from "../repo/leaveTypeRepo";
import { lockTenantScope } from "../repo/lock";
import { readWeeklyOffDays, writeWeeklyOffDays } from "../repo/settingsRepo";
import {
  leaveTypeCreateSchema,
  leaveTypePatchSchema,
  parseOrThrow,
  policyInputSchema,
  settingsSchema,
} from "../validation/leaveSchemas";

export type LeaveType = LeaveTypeRow;
export type LeavePolicy = LeavePolicyRow;

const LOCK_KEY = "leave-types";
const MANAGE = "hrm.leave.type.manage";

const assertTypeId = (id: string) => {
  if (!z.uuid().safeParse(id).success) throw new NotFoundError("Leave type not found");
};
const assertPolicyId = (id: string) => {
  if (!z.uuid().safeParse(id).success) throw new NotFoundError("Leave policy not found");
};
const manage = (ctx: RequestContext) => {
  assertModule(ctx, "hrm");
  assertPermission(ctx, MANAGE);
};

const audited = (t: LeaveTypeRow) => ({
  name: t.name,
  code: t.code,
  paid: t.paid,
  accrualMethod: t.accrualMethod,
  annualDays: t.annualDays,
  carryForwardMax: t.carryForwardMax,
  requiresDocumentAfterDays: t.requiresDocumentAfterDays,
  halfDayAllowed: t.halfDayAllowed,
  allowNegative: t.allowNegative,
  active: t.active,
  sortOrder: t.sortOrder,
});

/** Changed fields only (before/after). */
function diff<T extends Record<string, unknown>>(before: T, after: T) {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const k of Object.keys(after)) {
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) {
      b[k] = before[k];
      a[k] = after[k];
    }
  }
  return { before: b, after: a };
}

/** Needs `hrm.leave.read` or `hrm.leave.apply`; `includeInactive` additionally needs `hrm.leave.type.manage`. */
export async function listLeaveTypes(
  ctx: RequestContext,
  opts: { includeInactive?: boolean } = {},
  db: Db = getAppDb(),
): Promise<LeaveType[]> {
  assertModule(ctx, "hrm");
  if (opts.includeInactive) assertPermission(ctx, MANAGE);
  else if (!ctx.permissions.has("hrm.leave.read") && !ctx.permissions.has("hrm.leave.apply") && !ctx.permissions.has(MANAGE)) {
    throw new ForbiddenError("PERMISSION_DENIED", "Permission denied");
  }
  return withTenant(ctx.tenantId, (tx) => listLeaveTypeRows(tx, !!opts.includeInactive), db);
}

/** Needs `hrm.leave.type.manage`. Code is stored in capitals, unique case-insensitively, and never changes. */
export async function createLeaveType(ctx: RequestContext, input: unknown, db: Db = getAppDb()): Promise<LeaveType> {
  manage(ctx);
  const data = parseOrThrow(leaveTypeCreateSchema, input);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, LOCK_KEY);
      return createWithin(tx, ctx, data);
    },
    db,
  );
}

async function createWithin(
  tx: Tx,
  ctx: RequestContext,
  data: ReturnType<typeof leaveTypeCreateSchema.parse>,
): Promise<LeaveType> {
  if (await leaveTypeCodeTaken(tx, data.code)) {
    throw new ConflictError("LEAVE_TYPE_CODE_TAKEN", "A leave type with this code already exists");
  }
  const id = await insertLeaveTypeRow(tx, { tenantId: ctx.tenantId, ...data });
  const row = (await findLeaveTypeRow(tx, id))!;
  await recordAudit(tx, ctx, { action: "leave_type.created", entityType: "leave_type", entityId: id, after: audited(row) });
  return row;
}

/** Needs `hrm.leave.type.manage`. The code cannot be changed. */
export async function updateLeaveType(ctx: RequestContext, id: string, input: unknown, db: Db = getAppDb()): Promise<LeaveType> {
  manage(ctx);
  assertTypeId(id);
  const patch = parseOrThrow(leaveTypePatchSchema, input);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, LOCK_KEY);
      const before = await findLeaveTypeRow(tx, id);
      if (!before) throw new NotFoundError("Leave type not found");
      await updateLeaveTypeRow(tx, id, patch);
      const row = (await findLeaveTypeRow(tx, id))!;
      const d = diff(audited(before), audited(row));
      if (Object.keys(d.after).length > 0) {
        await recordAudit(tx, ctx, { action: "leave_type.updated", entityType: "leave_type", entityId: id, ...d });
      }
      return row;
    },
    db,
  );
}

async function setActive(ctx: RequestContext, id: string, active: boolean, db: Db): Promise<LeaveType> {
  manage(ctx);
  assertTypeId(id);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, LOCK_KEY);
      const before = await findLeaveTypeRow(tx, id);
      if (!before) throw new NotFoundError("Leave type not found");
      if (before.active === active) return before;
      await updateLeaveTypeRow(tx, id, { active });
      const row = (await findLeaveTypeRow(tx, id))!;
      await recordAudit(tx, ctx, {
        action: active ? "leave_type.activated" : "leave_type.deactivated",
        entityType: "leave_type",
        entityId: id,
        before: { active: before.active },
        after: { active },
      });
      return row;
    },
    db,
  );
}

/** Hides the type from the apply form; existing requests and balances keep working. There is no delete. */
export const deactivateLeaveType = (ctx: RequestContext, id: string, db: Db = getAppDb()) => setActive(ctx, id, false, db);
export const activateLeaveType = (ctx: RequestContext, id: string, db: Db = getAppDb()) => setActive(ctx, id, true, db);

/** Needs `hrm.leave.type.manage`. */
export async function listPolicies(ctx: RequestContext, leaveTypeId: string, db: Db = getAppDb()): Promise<LeavePolicy[]> {
  manage(ctx);
  assertTypeId(leaveTypeId);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      if (!(await findLeaveTypeRow(tx, leaveTypeId))) throw new NotFoundError("Leave type not found");
      return listPolicyRows(tx, leaveTypeId);
    },
    db,
  );
}

/** Needs `hrm.leave.type.manage`. One rule per (employment type, minimum tenure); an existing rule gets its days updated. */
export async function upsertPolicy(
  ctx: RequestContext,
  leaveTypeId: string,
  input: unknown,
  db: Db = getAppDb(),
): Promise<LeavePolicy> {
  manage(ctx);
  assertTypeId(leaveTypeId);
  const data = parseOrThrow(policyInputSchema, input);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, LOCK_KEY);
      if (!(await findLeaveTypeRow(tx, leaveTypeId))) throw new NotFoundError("Leave type not found");
      const existing = await findPolicyByRule(tx, leaveTypeId, data.employmentType, data.minTenureMonths);
      let id: string;
      if (existing) {
        id = existing.id;
        if (existing.days !== data.days) await updatePolicyDays(tx, id, data.days);
      } else {
        id = await insertPolicyRow(tx, { tenantId: ctx.tenantId, leaveTypeId, ...data });
      }
      const row = (await findPolicyRow(tx, id))!;
      if (!existing || existing.days !== data.days) {
        await recordAudit(tx, ctx, {
          action: "leave_policy.upserted",
          entityType: "leave_policy",
          entityId: id,
          ...(existing
            ? { before: { days: existing.days }, after: { days: row.days } }
            : { after: { leaveTypeId, employmentType: row.employmentType, minTenureMonths: row.minTenureMonths, days: row.days } }),
        });
      }
      return row;
    },
    db,
  );
}

/** Needs `hrm.leave.type.manage`. */
export async function deletePolicy(ctx: RequestContext, id: string, db: Db = getAppDb()): Promise<void> {
  manage(ctx);
  assertPolicyId(id);
  await withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, LOCK_KEY);
      const before = await findPolicyRow(tx, id);
      if (!before) throw new NotFoundError("Leave policy not found");
      await deletePolicyRow(tx, id);
      await recordAudit(tx, ctx, {
        action: "leave_policy.deleted",
        entityType: "leave_policy",
        entityId: id,
        before: { leaveTypeId: before.leaveTypeId, employmentType: before.employmentType, minTenureMonths: before.minTenureMonths, days: before.days },
      });
    },
    db,
  );
}

/** Any holder of a leave or holiday permission. */
export async function getHrmSettings(ctx: RequestContext, db: Db = getAppDb()): Promise<{ weeklyOffDays: number[] }> {
  assertModule(ctx, "hrm");
  const ok = ["hrm.leave.apply", "hrm.leave.read", "hrm.leave.approve", "hrm.leave.manage", MANAGE, "hrm.holiday.read", "hrm.holiday.manage"].some(
    (c) => ctx.permissions.has(c),
  );
  if (!ok) throw new ForbiddenError("PERMISSION_DENIED", "Permission denied");
  return { weeklyOffDays: await withTenant(ctx.tenantId, (tx) => readWeeklyOffDays(tx), db) };
}

/** Needs `hrm.leave.type.manage`. Days are ISO weekdays 1 (Mon) to 7 (Sun). */
export async function updateHrmSettings(ctx: RequestContext, input: unknown, db: Db = getAppDb()): Promise<{ weeklyOffDays: number[] }> {
  manage(ctx);
  const data = parseOrThrow(settingsSchema, input);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "hrm-settings");
      const before = await readWeeklyOffDays(tx);
      await writeWeeklyOffDays(tx, ctx.tenantId, data.weeklyOffDays);
      if (JSON.stringify(before) !== JSON.stringify(data.weeklyOffDays)) {
        await recordAudit(tx, ctx, {
          action: "hrm_settings.updated",
          entityType: "hrm_settings",
          before: { weeklyOffDays: before },
          after: { weeklyOffDays: data.weeklyOffDays },
        });
      }
      return { weeklyOffDays: data.weeklyOffDays };
    },
    db,
  );
}

/** Draft Sri Lankan template. Unverified: confirm against your policy and the Shop and Office Employees Act. */
export const LEAVE_TEMPLATE = [
  { code: "ANNUAL", name: "Annual leave", paid: true, accrualMethod: "prorated", annualDays: 14, carryForwardMax: 0, requiresDocumentAfterDays: null, halfDayAllowed: true, allowNegative: false, sortOrder: 1 },
  { code: "CASUAL", name: "Casual leave", paid: true, accrualMethod: "annual", annualDays: 7, carryForwardMax: 0, requiresDocumentAfterDays: null, halfDayAllowed: true, allowNegative: false, sortOrder: 2 },
  { code: "SICK", name: "Sick leave", paid: true, accrualMethod: "annual", annualDays: 7, carryForwardMax: 0, requiresDocumentAfterDays: 2, halfDayAllowed: true, allowNegative: false, sortOrder: 3 },
  { code: "NOPAY", name: "No-pay leave", paid: false, accrualMethod: "annual", annualDays: 0, carryForwardMax: 0, requiresDocumentAfterDays: null, halfDayAllowed: true, allowNegative: true, sortOrder: 4 },
] as const;

/** Needs `hrm.leave.type.manage`. Idempotent by code (case-insensitive); returns the codes created. */
export async function seedLeaveTemplate(ctx: RequestContext, db: Db = getAppDb()): Promise<{ created: string[] }> {
  manage(ctx);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, LOCK_KEY);
      const created: string[] = [];
      for (const t of LEAVE_TEMPLATE) {
        if (await leaveTypeCodeTaken(tx, t.code)) continue;
        await createWithin(tx, ctx, leaveTypeCreateSchema.parse(t));
        created.push(t.code);
      }
      return { created };
    },
    db,
  );
}

type EntitlementEmployee = { employmentType: LeavePolicyRow["employmentType"] & string; joinedOn: string };

/** Whole months from `joinedOn` to 1 January of `year` (negative -> 0). */
function tenureMonthsOnJan1(joinedOn: string, year: number): number {
  const [y, m, d] = joinedOn.split("-").map(Number) as [number, number, number];
  const months = (year - y) * 12 + (1 - m) - (1 < d ? 1 : 0);
  return Math.max(0, months);
}

/**
 * Pure. Best matching policy: employment type equal or null, `minTenureMonths` not above the tenure on 1 Jan of
 * `year`; the highest tenure band wins, then a type-specific rule beats a null one. Falls back to `type.annualDays`.
 * The first argument is the transaction (unused; kept for the shared signature).
 */
export function resolveEntitlement(
  _tx: unknown,
  employee: EntitlementEmployee,
  type: Pick<LeaveTypeRow, "annualDays">,
  policies: Pick<LeavePolicyRow, "employmentType" | "minTenureMonths" | "days">[],
  year: number,
): number {
  const tenure = tenureMonthsOnJan1(employee.joinedOn, year);
  let best: (typeof policies)[number] | undefined;
  for (const p of policies) {
    if (p.employmentType !== null && p.employmentType !== employee.employmentType) continue;
    if (p.minTenureMonths > tenure) continue;
    if (
      !best ||
      p.minTenureMonths > best.minTenureMonths ||
      (p.minTenureMonths === best.minTenureMonths && best.employmentType === null && p.employmentType !== null)
    ) {
      best = p;
    }
  }
  return best ? best.days : type.annualDays;
}
