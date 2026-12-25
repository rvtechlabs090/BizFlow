import { z } from "zod";
import { ConflictError, NotFoundError } from "@/lib/errors";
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
  countDesignationEmployees,
  countDesignationReports,
  deleteDesignationRow,
  designationTitleTaken,
  findDesignationRow,
  insertDesignationRow,
  listDesignationRows,
  updateDesignationRow,
  wouldCreateDesignationCycle,
  type DesignationRow,
} from "../repo/designationRepo";
import { lockTenantScope } from "../repo/lock";
import { designationCreateSchema, designationPatchSchema, parseOrThrow } from "../validation/orgSchemas";

export type Designation = DesignationRow;

const audited = (d: DesignationRow) => ({
  title: d.title,
  level: d.level,
  reportsToDesignationId: d.reportsToDesignationId,
});

const assertId = (id: string) => {
  if (!z.uuid().safeParse(id).success) throw new NotFoundError("Designation not found");
};

const guard = (ctx: RequestContext, code: string) => {
  assertModule(ctx, "hrm");
  assertPermission(ctx, code);
};

async function checkReportsTo(tx: Tx, id: string | null, target: string) {
  if (!(await findDesignationRow(tx, target))) throw new NotFoundError("Designation not found");
  if (id && (await wouldCreateDesignationCycle(tx, id, target))) {
    throw new ConflictError("DESIGNATION_CYCLE", "A designation cannot report to itself or to one that reports to it");
  }
}

/** Needs `hrm.designation.read`. Ordered by title. */
export async function listDesignations(ctx: RequestContext, db: Db = getAppDb()): Promise<Designation[]> {
  guard(ctx, "hrm.designation.read");
  return withTenant(ctx.tenantId, (tx) => listDesignationRows(tx), db);
}

/** Needs `hrm.designation.manage`. Title unique per tenant (case-insensitive). */
export async function createDesignation(ctx: RequestContext, input: unknown, db: Db = getAppDb()): Promise<Designation> {
  guard(ctx, "hrm.designation.manage");
  const data = parseOrThrow(designationCreateSchema, input);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "designations");
      if (await designationTitleTaken(tx, data.title)) {
        throw new ConflictError("DESIGNATION_TITLE_TAKEN", "A designation with this title already exists");
      }
      if (data.reportsToDesignationId) await checkReportsTo(tx, null, data.reportsToDesignationId);
      const id = await insertDesignationRow(tx, {
        tenantId: ctx.tenantId,
        title: data.title,
        level: data.level ?? null,
        reportsToDesignationId: data.reportsToDesignationId ?? null,
      });
      const row = (await findDesignationRow(tx, id))!;
      await recordAudit(tx, ctx, { action: "designation.created", entityType: "designation", entityId: id, after: audited(row) });
      return row;
    },
    db,
  );
}

/** Needs `hrm.designation.manage`. Another tenant's (or unknown) id -> NotFoundError. */
export async function updateDesignation(
  ctx: RequestContext,
  id: string,
  input: unknown,
  db: Db = getAppDb(),
): Promise<Designation> {
  guard(ctx, "hrm.designation.manage");
  assertId(id);
  const patch = parseOrThrow(designationPatchSchema, input);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "designations");
      const before = await findDesignationRow(tx, id);
      if (!before) throw new NotFoundError("Designation not found");
      if (patch.title !== undefined && (await designationTitleTaken(tx, patch.title, id))) {
        throw new ConflictError("DESIGNATION_TITLE_TAKEN", "A designation with this title already exists");
      }
      if (patch.reportsToDesignationId && patch.reportsToDesignationId !== before.reportsToDesignationId) {
        await checkReportsTo(tx, id, patch.reportsToDesignationId);
      }
      await updateDesignationRow(tx, id, patch);
      const row = (await findDesignationRow(tx, id))!;
      await recordAudit(tx, ctx, {
        action: "designation.updated",
        entityType: "designation",
        entityId: id,
        before: audited(before),
        after: audited(row),
      });
      return row;
    },
    db,
  );
}

/** Needs `hrm.designation.manage`. Blocked while employees (or other designations) use it. */
export async function deleteDesignation(ctx: RequestContext, id: string, db: Db = getAppDb()): Promise<void> {
  guard(ctx, "hrm.designation.manage");
  assertId(id);
  await withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "designations");
      const before = await findDesignationRow(tx, id);
      if (!before) throw new NotFoundError("Designation not found");
      if ((await countDesignationEmployees(tx, id)) > 0 || (await countDesignationReports(tx, id)) > 0) {
        throw new ConflictError("DESIGNATION_IN_USE", "Employees or other designations still use this designation");
      }
      await deleteDesignationRow(tx, id);
      await recordAudit(tx, ctx, { action: "designation.deleted", entityType: "designation", entityId: id, before: audited(before) });
    },
    db,
  );
}
