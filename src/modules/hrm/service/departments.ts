import { z } from "zod";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import {
  assertModule,
  assertPermission,
  getAppDb,
  invalidateTenantCache,
  recordAudit,
  withTenant,
  type Db,
  type RequestContext,
  type Tx,
} from "@/modules/core";
import {
  branchExists,
  countChildDepartments,
  countDepartmentEmployees,
  deleteDepartmentRow,
  departmentNameTaken,
  findDepartmentRow,
  insertDepartmentRow,
  isHeadEligible,
  listDepartmentRows,
  listHeadCandidateRows,
  updateDepartmentRow,
  wouldCreateDepartmentCycle,
  type DepartmentRow,
} from "../repo/departmentRepo";
import { lockTenantScope } from "../repo/lock";
import { departmentCreateSchema, departmentPatchSchema, parseOrThrow } from "../validation/orgSchemas";

export type Department = DepartmentRow;

const audited = (d: DepartmentRow) => ({
  name: d.name,
  code: d.code,
  parentId: d.parentId,
  headEmployeeId: d.headEmployeeId,
  branchId: d.branchId,
});

const assertId = (id: string) => {
  if (!z.uuid().safeParse(id).success) throw new NotFoundError("Department not found");
};

const guard = (ctx: RequestContext, code: string) => {
  assertModule(ctx, "hrm");
  assertPermission(ctx, code);
};

async function checkParent(tx: Tx, id: string | null, parentId: string) {
  if (!(await findDepartmentRow(tx, parentId))) throw new NotFoundError("Parent department not found");
  if (id && (await wouldCreateDepartmentCycle(tx, id, parentId))) {
    throw new ConflictError("DEPARTMENT_CYCLE", "A department cannot sit under itself or one of its sub-departments");
  }
}
async function checkHead(tx: Tx, headId: string) {
  if (!(await isHeadEligible(tx, headId))) {
    throw new ValidationError({ headEmployeeId: ["Choose an active employee of this business"] });
  }
}
async function checkBranch(tx: Tx, branchId: string) {
  if (!(await branchExists(tx, branchId))) throw new NotFoundError("Branch not found");
}

/** Needs `hrm.department.read`. Ordered by name. */
export async function listDepartments(ctx: RequestContext, db: Db = getAppDb()): Promise<Department[]> {
  guard(ctx, "hrm.department.read");
  return withTenant(ctx.tenantId, (tx) => listDepartmentRows(tx), db);
}

/** Needs `hrm.department.manage`. Active/on-notice employees offered as department heads. */
export async function listDepartmentHeadOptions(
  ctx: RequestContext,
  db: Db = getAppDb(),
): Promise<{ id: string; employeeNo: string; fullName: string }[]> {
  guard(ctx, "hrm.department.manage");
  return withTenant(ctx.tenantId, (tx) => listHeadCandidateRows(tx), db);
}

/** Needs `hrm.department.manage`. Name unique per tenant (case-insensitive); parent must not form a cycle. */
export async function createDepartment(ctx: RequestContext, input: unknown, db: Db = getAppDb()): Promise<Department> {
  guard(ctx, "hrm.department.manage");
  const data = parseOrThrow(departmentCreateSchema, input);
  const out = await withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "departments");
      if (await departmentNameTaken(tx, data.name)) {
        throw new ConflictError("DEPARTMENT_NAME_TAKEN", "A department with this name already exists");
      }
      if (data.parentId) await checkParent(tx, null, data.parentId);
      if (data.headEmployeeId) await checkHead(tx, data.headEmployeeId);
      if (data.branchId) await checkBranch(tx, data.branchId);
      const id = await insertDepartmentRow(tx, {
        tenantId: ctx.tenantId,
        name: data.name,
        code: data.code ?? null,
        parentId: data.parentId ?? null,
        headEmployeeId: data.headEmployeeId ?? null,
        branchId: data.branchId ?? null,
      });
      const row = (await findDepartmentRow(tx, id))!;
      await recordAudit(tx, ctx, { action: "department.created", entityType: "department", entityId: id, after: audited(row) });
      return row;
    },
    db,
  );
  if (out.headEmployeeId || out.parentId || out.branchId) invalidateTenantCache(ctx.tenantId);
  return out;
}

/** Needs `hrm.department.manage`. Another tenant's (or unknown) id -> NotFoundError. */
export async function updateDepartment(
  ctx: RequestContext,
  id: string,
  input: unknown,
  db: Db = getAppDb(),
): Promise<Department> {
  guard(ctx, "hrm.department.manage");
  assertId(id);
  const patch = parseOrThrow(departmentPatchSchema, input);
  let scopeChanged = false;
  const out = await withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "departments");
      const before = await findDepartmentRow(tx, id);
      if (!before) throw new NotFoundError("Department not found");
      if (patch.name !== undefined && (await departmentNameTaken(tx, patch.name, id))) {
        throw new ConflictError("DEPARTMENT_NAME_TAKEN", "A department with this name already exists");
      }
      if (patch.parentId !== undefined && patch.parentId !== before.parentId && patch.parentId !== null) {
        await checkParent(tx, id, patch.parentId);
      }
      if (patch.headEmployeeId && patch.headEmployeeId !== before.headEmployeeId) await checkHead(tx, patch.headEmployeeId);
      if (patch.branchId && patch.branchId !== before.branchId) await checkBranch(tx, patch.branchId);
      await updateDepartmentRow(tx, id, patch);
      const row = (await findDepartmentRow(tx, id))!;
      scopeChanged =
        row.parentId !== before.parentId || row.headEmployeeId !== before.headEmployeeId || row.branchId !== before.branchId;
      await recordAudit(tx, ctx, {
        action: "department.updated",
        entityType: "department",
        entityId: id,
        before: audited(before),
        after: audited(row),
      });
      return row;
    },
    db,
  );
  if (scopeChanged) invalidateTenantCache(ctx.tenantId);
  return out;
}

/** Needs `hrm.department.manage`. Blocked while the department has employees or sub-departments. */
export async function deleteDepartment(ctx: RequestContext, id: string, db: Db = getAppDb()): Promise<void> {
  guard(ctx, "hrm.department.manage");
  assertId(id);
  await withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "departments");
      const before = await findDepartmentRow(tx, id);
      if (!before) throw new NotFoundError("Department not found");
      if ((await countChildDepartments(tx, id)) > 0 || (await countDepartmentEmployees(tx, id)) > 0) {
        throw new ConflictError("DEPARTMENT_NOT_EMPTY", "Move its employees and sub-departments elsewhere first");
      }
      try {
        await deleteDepartmentRow(tx, id);
      } catch (err) {
        // A concurrent move into this department (employee/child FK) slipped past the counts.
        const e = err as { code?: unknown; cause?: { code?: unknown } };
        if ((e.cause?.code ?? e.code) === "23503") {
          throw new ConflictError("DEPARTMENT_NOT_EMPTY", "Move its employees and sub-departments elsewhere first");
        }
        throw err;
      }
      await recordAudit(tx, ctx, { action: "department.deleted", entityType: "department", entityId: id, before: audited(before) });
    },
    db,
  );
  invalidateTenantCache(ctx.tenantId);
}
