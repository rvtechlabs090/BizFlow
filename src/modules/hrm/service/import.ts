import { ConflictError, ValidationError } from "@/lib/errors";
import { newId } from "@/lib/ids";
import {
  assertModule,
  assertPermission,
  getAppDb,
  publishEvent,
  recordAudit,
  withTenant,
  type Db,
  type RequestContext,
  type Tx,
} from "@/modules/core";
import { insertDepartmentRow } from "../repo/departmentRepo";
import { insertDesignationRow } from "../repo/designationRepo";
import {
  countActiveEmployees,
  insertEmployee,
  lockTenantKey,
  managerChainFrom,
  nextEmployeeNumber,
  planEmployeeLimit,
} from "../repo/employeeRepo";
import { insertHistory } from "../repo/historyRepo";
import { loadImportLookups } from "../repo/importRepo";
import { lockTenantScope } from "../repo/lock";
import {
  importTemplateCsv,
  parseImportCsv,
  validateImportRow,
  type ImportRawRow,
  type ImportRowError,
  type ImportRowValue,
} from "../validation/importSchema";

const IMPORT = "hrm.employee.import";
const MAX_MANAGER_DEPTH = 20;

export type ImportPreview = {
  rowCount: number;
  toCreate: number;
  newDepartments: string[];
  newDesignations: string[];
  errors: { row: number; field: string; message: string }[];
};

type Planned = {
  row: number;
  id: string;
  value: ImportRowValue;
  departmentKey: string | null; // lower(name)
  designationKey: string | null;
  branchId: string | null;
  /** existing employee id, or the planned id of an earlier row of the file */
  managerId: string | null;
};

type Analysis = {
  rowCount: number;
  planned: Planned[];
  errors: ImportRowError[];
  newDepartments: Map<string, string>; // lower -> display name
  newDesignations: Map<string, string>;
  planLimitExceeded: boolean;
  takenNumbers: Set<string>;
  existingDepartments: Map<string, string>;
  existingDesignations: Map<string, string>;
};

const lc = (s: string) => s.toLowerCase();

/** Validates the whole file against the tenant's data. Pure reads: shared by preview and commit. */
async function analyze(tx: Tx, ctx: RequestContext, csvText: string, createMissing: boolean): Promise<Analysis> {
  const { rows } = parseImportCsv(csvText);
  const lookups = await loadImportLookups(tx, ctx.tenantId);

  const existingNo = new Map(lookups.employees.map((e) => [lc(e.employeeNo), e]));
  const existingNic = new Set(lookups.employees.flatMap((e) => (e.nic ? [lc(e.nic)] : [])));
  const existingEmail = new Set(lookups.employees.flatMap((e) => (e.email ? [lc(e.email)] : [])));
  const fileNo = new Map<string, Planned>();
  const fileNic = new Set<string>();
  const fileEmail = new Set<string>();
  const depthOf = new Map<string, number>(); // planned id -> chain length including itself
  const chainCache = new Map<string, number>();

  const errors: ImportRowError[] = [];
  const planned: Planned[] = [];
  const newDepartments = new Map<string, string>();
  const newDesignations = new Map<string, string>();

  const rowIssues = async (raw: ImportRawRow): Promise<void> => {
    const r = raw.row;
    const err = (field: string, message: string) => errors.push({ row: r, field, message });
    const { value, errors: fieldErrors } = validateImportRow(raw.cells);
    for (const e of fieldErrors) err(e.field, e.message);
    const cell = (k: keyof ImportRawRow["cells"]) => raw.cells[k].trim();
    let ok = !!value;

    // duplicates (employee_no / NIC / email) against existing rows and earlier rows of the file
    if (value?.employeeNo) {
      const k = lc(value.employeeNo);
      if (existingNo.has(k) || fileNo.has(k)) {
        err("employee_no", `Employee number "${value.employeeNo}" is already in use${fileNo.has(k) ? ` (row ${fileNo.get(k)!.row})` : ""}`);
        ok = false;
      }
    }
    if (value?.nic) {
      const k = lc(value.nic);
      if (existingNic.has(k) || fileNic.has(k)) {
        err("nic", "This NIC is already registered");
        ok = false;
      }
    }
    if (value?.email) {
      const k = lc(value.email);
      if (existingEmail.has(k) || fileEmail.has(k)) {
        err("email", "This email is already used by another employee");
        ok = false;
      }
    }

    // references by name / number
    const resolve = (
      col: "department" | "designation",
      existing: Map<string, string>,
      fresh: Map<string, string>,
      max: number,
    ): string | null => {
      const name = cell(col);
      if (!name) return null;
      const k = lc(name);
      if (existing.has(k) || fresh.has(k)) return k;
      if (!createMissing) {
        err(col, `Unknown ${col} "${name}"`);
        ok = false;
        return null;
      }
      if (name.length < 2 || name.length > max) {
        err(col, `${col === "department" ? "Department name" : "Designation title"} must be 2-${max} characters`);
        ok = false;
        return null;
      }
      fresh.set(k, name);
      return k;
    };
    const departmentKey = resolve("department", lookups.departments, newDepartments, 100);
    const designationKey = resolve("designation", lookups.designations, newDesignations, 100);

    let branchId: string | null = null;
    if (cell("branch")) {
      branchId = lookups.branches.get(lc(cell("branch"))) ?? null;
      if (!branchId) {
        err("branch", `Unknown branch "${cell("branch")}"`);
        ok = false;
      }
    }

    let managerId: string | null = null;
    let managerDepth = 0;
    if (cell("manager_employee_no")) {
      const mk = lc(cell("manager_employee_no"));
      const inFile = fileNo.get(mk);
      const inDb = existingNo.get(mk);
      if (inFile) {
        managerId = inFile.id;
        managerDepth = depthOf.get(inFile.id) ?? 1;
      } else if (inDb) {
        if (inDb.status !== "active" && inDb.status !== "on_notice") {
          err("manager_employee_no", "Manager must be an active employee");
          ok = false;
        } else {
          managerId = inDb.id;
          if (!chainCache.has(inDb.id)) chainCache.set(inDb.id, (await managerChainFrom(tx, ctx.tenantId, inDb.id)).length);
          managerDepth = chainCache.get(inDb.id)!;
        }
      } else {
        err("manager_employee_no", `No employee "${cell("manager_employee_no")}" (a manager must exist or appear earlier in the file)`);
        ok = false;
      }
      if (managerId && managerDepth > MAX_MANAGER_DEPTH) {
        err("manager_employee_no", `The reporting chain may be at most ${MAX_MANAGER_DEPTH} levels deep`);
        ok = false;
        managerId = null;
      }
    }

    if (!ok || !value) return;
    const p: Planned = { row: r, id: newId(), value, departmentKey, designationKey, branchId, managerId };
    planned.push(p);
    depthOf.set(p.id, managerDepth + 1);
    if (value.employeeNo) fileNo.set(lc(value.employeeNo), p);
    if (value.nic) fileNic.add(lc(value.nic));
    if (value.email) fileEmail.add(lc(value.email));
  };

  for (const raw of rows) await rowIssues(raw);

  // Plan limit for the whole batch
  const limit = await planEmployeeLimit(tx, ctx.tenantId);
  const planLimitExceeded = limit !== null && (await countActiveEmployees(tx)) + planned.length > limit;

  const takenNumbers = new Set<string>([...existingNo.keys(), ...fileNo.keys()]);
  return {
    rowCount: rows.length,
    planned,
    errors,
    newDepartments,
    newDesignations,
    planLimitExceeded,
    takenNumbers,
    existingDepartments: lookups.departments,
    existingDesignations: lookups.designations,
  };
}

const guard = (ctx: RequestContext) => {
  assertModule(ctx, "hrm");
  assertPermission(ctx, IMPORT);
};

const sortedErrors = (errors: ImportRowError[]) =>
  [...errors].sort((a, b) => a.row - b.row || a.field.localeCompare(b.field));

/** Needs `hrm.employee.import`. Read-only: validates the file and reports what a commit would do. */
export async function previewEmployeeImport(
  ctx: RequestContext,
  csvText: string,
  opts: { createMissing: boolean },
  db: Db = getAppDb(),
): Promise<ImportPreview> {
  guard(ctx);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const a = await analyze(tx, ctx, csvText, opts.createMissing);
      const errors = sortedErrors(a.errors);
      if (a.planLimitExceeded) {
        errors.unshift({ row: 0, field: "plan", message: "Importing this file would exceed your plan's employee limit" });
      }
      return {
        rowCount: a.rowCount,
        toCreate: a.planned.length,
        newDepartments: [...a.newDepartments.values()],
        newDesignations: [...a.newDesignations.values()],
        errors,
      };
    },
    db,
  );
}

/** Non-sensitive fields only (the audit redactor masks the rest, but we never pass them). */
const auditedRow = (p: Planned, employeeNo: string, ids: { departmentId: string | null; designationId: string | null }) => ({
  employeeNo,
  firstName: p.value.firstName,
  lastName: p.value.lastName,
  email: p.value.email ?? null,
  phone: p.value.phone ?? null,
  address: p.value.address ?? null,
  gender: p.value.gender ?? null,
  maritalStatus: p.value.maritalStatus ?? null,
  departmentId: ids.departmentId,
  designationId: ids.designationId,
  branchId: p.branchId,
  managerEmployeeId: p.managerId,
  employmentType: p.value.employmentType,
  joinedOn: p.value.joinedOn,
  probationEndsOn: p.value.probationEndsOn ?? null,
  via: "import",
});

/**
 * Needs `hrm.employee.import`. All-or-nothing in one transaction: any row error throws
 * `ValidationError` (nothing is written); plan-limit overflow throws `ConflictError("PLAN_LIMIT")`.
 */
export async function commitEmployeeImport(
  ctx: RequestContext,
  csvText: string,
  opts: { createMissing: boolean },
  db: Db = getAppDb(),
): Promise<{ created: number }> {
  guard(ctx);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      // Same lock as createEmployee/updateEmployee: numbering, plan limit and duplicate checks stay exact.
      await lockTenantKey(tx, ctx.tenantId, "employees");
      if (opts.createMissing) {
        await lockTenantScope(tx, ctx.tenantId, "departments");
        await lockTenantScope(tx, ctx.tenantId, "designations");
      }
      const a = await analyze(tx, ctx, csvText, opts.createMissing);
      if (a.errors.length > 0) {
        const fieldErrors: Record<string, string[]> = {};
        for (const e of sortedErrors(a.errors)) (fieldErrors[`row ${e.row}: ${e.field}`] ??= []).push(e.message);
        throw new ValidationError(fieldErrors);
      }
      if (a.planLimitExceeded) throw new ConflictError("PLAN_LIMIT", "Your plan's employee limit would be exceeded by this import");

      const deptIds = new Map(a.existingDepartments);
      for (const [k, name] of a.newDepartments) {
        const id = await insertDepartmentRow(tx, { tenantId: ctx.tenantId, name, code: null, parentId: null, headEmployeeId: null, branchId: null });
        deptIds.set(k, id);
        await recordAudit(tx, ctx, { action: "department.created", entityType: "department", entityId: id, after: { name, via: "import" } });
      }
      const desigIds = new Map(a.existingDesignations);
      for (const [k, title] of a.newDesignations) {
        const id = await insertDesignationRow(tx, { tenantId: ctx.tenantId, title, level: null, reportsToDesignationId: null });
        desigIds.set(k, id);
        await recordAudit(tx, ctx, { action: "designation.created", entityType: "designation", entityId: id, after: { title, via: "import" } });
      }

      const taken = a.takenNumbers;
      const nextNumber = async (): Promise<string> => {
        for (let i = 0; i < 1000; i++) {
          const candidate = await nextEmployeeNumber(tx, ctx.tenantId);
          if (!taken.has(lc(candidate))) {
            taken.add(lc(candidate));
            return candidate;
          }
        }
        throw new ConflictError("EMPLOYEE_NO_TAKEN", "Could not generate an employee number");
      };

      // Rows are inserted in file order, so a manager (always an earlier row) exists before its reports.
      for (const p of a.planned) {
        const employeeNo = p.value.employeeNo ?? (await nextNumber());
        const departmentId = p.departmentKey ? (deptIds.get(p.departmentKey) ?? null) : null;
        const designationId = p.designationKey ? (desigIds.get(p.designationKey) ?? null) : null;
        const row = await insertEmployee(tx, {
          id: p.id,
          tenantId: ctx.tenantId,
          employeeNo,
          firstName: p.value.firstName,
          lastName: p.value.lastName,
          fullName: `${p.value.firstName} ${p.value.lastName}`,
          email: p.value.email ?? null,
          phone: p.value.phone ?? null,
          address: p.value.address ?? null,
          gender: p.value.gender ?? null,
          maritalStatus: p.value.maritalStatus ?? null,
          departmentId,
          designationId,
          branchId: p.branchId,
          managerEmployeeId: p.managerId,
          employmentType: p.value.employmentType,
          joinedOn: p.value.joinedOn,
          probationEndsOn: p.value.probationEndsOn ?? null,
          nic: p.value.nic ?? null,
          dob: p.value.dob ?? null,
        });
        await insertHistory(tx, {
          tenantId: ctx.tenantId,
          employeeId: p.id,
          effectiveOn: row.joinedOn,
          changeType: "join",
          from: null,
          to: {
            departmentId,
            designationId,
            branchId: p.branchId,
            managerEmployeeId: p.managerId,
            employmentType: row.employmentType,
          },
          createdBy: ctx.userId,
        });
        await publishEvent(tx, ctx.tenantId, "EmployeeJoined", { employeeId: p.id, joinedOn: row.joinedOn });
        await recordAudit(tx, ctx, {
          action: "employee.created",
          entityType: "employee",
          entityId: p.id,
          after: auditedRow(p, employeeNo, { departmentId, designationId }),
        });
      }

      await recordAudit(tx, ctx, {
        action: "employee.imported",
        entityType: "employee_import",
        entityId: newId(),
        after: {
          created: a.planned.length,
          newDepartments: [...a.newDepartments.values()],
          newDesignations: [...a.newDesignations.values()],
          createMissing: opts.createMissing,
        },
      });
      return { created: a.planned.length };
    },
    db,
  );
}

/** Needs `hrm.employee.import`. The downloadable template (header plus one example row). */
export function getEmployeeImportTemplate(ctx: RequestContext): string {
  guard(ctx);
  return importTemplateCsv();
}
