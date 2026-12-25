import { z } from "zod";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { decryptField, encryptField } from "@/lib/crypto";
import { newId } from "@/lib/ids";
import {
  assertModule,
  assertPermission,
  getAppDb,
  invalidateTenantCache,
  publishEvent,
  recordAudit,
  withTenant,
  type Db,
  type RequestContext,
  type Tx,
} from "@/modules/core";
import {
  branchExists,
  branchName,
  countActiveEmployees,
  deleteEmergencyContact,
  departmentExists,
  departmentName,
  designationExists,
  designationTitle,
  emailTaken,
  employeeName,
  employeeNoTaken,
  findEmployeeInScope,
  insertEmergencyContact,
  insertEmployee,
  isActiveEmployee,
  linkedMembershipId,
  listEmergencyContacts,
  listEmployeeRows,
  managerChainFrom,
  nextEmployeeNumber,
  nicTaken,
  planEmployeeLimit,
  subtreeDepth,
  tenantTimezone,
  updateEmployeeRow,
  type EmployeeInsert,
  type EmployeeRow,
  type SummaryRow,
} from "../repo/employeeRepo";
import { lockTenantScope } from "../repo/lock";
import { todayIn, validateDates } from "./dates";
import { insertHistory, listHistoryRows, type ChangeType } from "../repo/historyRepo";
import {
  SENSITIVE_INPUT_KEYS,
  emergencyContactSchema,
  employeeCreateSchema,
  employeeQuerySchema,
  employeeUpdateSchema,
  isoDate,
  parseOrThrow,
  type EmployeeUpdateInput,
} from "../validation/employeeSchemas";

const READ = "hrm.employee.read";
const CREATE = "hrm.employee.create";
const UPDATE = "hrm.employee.update";
const SENSITIVE = "hrm.employee.sensitive.read";
const EXITED = ["resigned", "terminated", "retired"];
const MAX_MANAGER_DEPTH = 20;
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

export type EmployeeSummary = SummaryRow;
export type EmergencyContact = { id: string; name: string; relationship: string; phone: string };
export type EmployeeDetail = EmployeeSummary & {
  branchName: string | null;
  firstName: string;
  lastName: string;
  address: string | null;
  managerEmployeeId: string | null;
  managerName: string | null;
  probationEndsOn: string | null;
  confirmedOn: string | null;
  leftOn: string | null;
  gender: EmployeeRow["gender"];
  maritalStatus: EmployeeRow["maritalStatus"];
  nic: string | null;
  dob: string | null;
  bankName: string | null;
  bankBranch: string | null;
  bankAccountNo: string | null;
  sensitiveHidden: boolean;
  emergencyContacts: EmergencyContact[];
  linkedMembershipId: string | null;
};
export type HistoryEntry = {
  id: string;
  effectiveOn: string;
  changeType: string;
  from: unknown;
  to: unknown;
  note: string | null;
  createdAt: Date;
};

const aad = (tenantId: string, employeeId: string) => `${tenantId}:employee:${employeeId}`;
const notFound = () => new NotFoundError("Employee not found");
const emailTakenError = () => new ConflictError("EMPLOYEE_EMAIL_TAKEN", "This email is already used by another employee");
const fieldError = (field: string, message: string) => new ValidationError({ [field]: [message] });

/** Sensitive columns visible to holders of the permission, or to the employee themself. */
const canSeeSensitive = (ctx: RequestContext, employeeId: string) =>
  ctx.permissions.has(SENSITIVE) || ctx.employeeId === employeeId;

function requireSensitivePermission(ctx: RequestContext, data: Record<string, unknown>): void {
  if (ctx.permissions.has(SENSITIVE)) return;
  const errs: Record<string, string[]> = {};
  for (const k of SENSITIVE_INPUT_KEYS) {
    if (data[k] !== undefined) errs[k] = ["You are not allowed to set this field"];
  }
  if (Object.keys(errs).length) throw new ValidationError(errs);
}

async function toDetail(tx: Tx, ctx: RequestContext, row: EmployeeRow): Promise<EmployeeDetail> {
  const visible = canSeeSensitive(ctx, row.id);
  const [dept, desig, mgr, contacts, membership, branch] = await Promise.all([
    row.departmentId ? departmentName(tx, row.departmentId) : null,
    row.designationId ? designationTitle(tx, row.designationId) : null,
    row.managerEmployeeId ? employeeName(tx, row.managerEmployeeId) : null,
    listEmergencyContacts(tx, row.id),
    linkedMembershipId(tx, ctx.tenantId, row.id),
    row.branchId ? branchName(tx, ctx.tenantId, row.branchId) : null,
  ]);
  return {
    id: row.id,
    employeeNo: row.employeeNo,
    fullName: row.fullName,
    email: row.email,
    phone: row.phone,
    departmentId: row.departmentId,
    departmentName: dept,
    designationId: row.designationId,
    designationTitle: desig,
    branchId: row.branchId,
    branchName: branch,
    employmentType: row.employmentType,
    status: row.status,
    joinedOn: row.joinedOn,
    photoFileId: row.photoFileId,
    firstName: row.firstName,
    lastName: row.lastName,
    address: row.address,
    managerEmployeeId: row.managerEmployeeId,
    managerName: mgr,
    probationEndsOn: row.probationEndsOn,
    confirmedOn: row.confirmedOn,
    leftOn: row.leftOn,
    gender: row.gender,
    maritalStatus: row.maritalStatus,
    nic: visible ? row.nic : null,
    dob: visible ? row.dob : null,
    bankName: visible ? row.bankName : null,
    bankBranch: visible ? row.bankBranch : null,
    bankAccountNo: visible && row.bankAccountNo ? decryptField(row.bankAccountNo, { aad: aad(row.tenantId, row.id) }) : null,
    sensitiveHidden: !visible,
    emergencyContacts: contacts.map((c) => ({ id: c.id, name: c.name, relationship: c.relationship, phone: c.phone })),
    linkedMembershipId: membership,
  };
}

/** Non-sensitive fields only (the audit redactor masks the rest, but we never pass them). */
const audited = (r: EmployeeRow) => ({
  employeeNo: r.employeeNo,
  firstName: r.firstName,
  lastName: r.lastName,
  email: r.email,
  phone: r.phone,
  address: r.address,
  gender: r.gender,
  maritalStatus: r.maritalStatus,
  departmentId: r.departmentId,
  designationId: r.designationId,
  branchId: r.branchId,
  managerEmployeeId: r.managerEmployeeId,
  employmentType: r.employmentType,
  joinedOn: r.joinedOn,
  probationEndsOn: r.probationEndsOn,
});

/** Department / designation / branch ids must exist in the tenant. */
async function validateRefs(
  tx: Tx,
  tenantId: string,
  d: { departmentId?: string | null; designationId?: string | null; branchId?: string | null },
): Promise<void> {
  if (d.departmentId && !(await departmentExists(tx, d.departmentId))) throw fieldError("departmentId", "Department not found");
  if (d.designationId && !(await designationExists(tx, d.designationId))) throw fieldError("designationId", "Designation not found");
  if (d.branchId && !(await branchExists(tx, tenantId, d.branchId))) throw fieldError("branchId", "Branch not found");
}

/**
 * Manager must be an active/on-notice employee of the tenant. By design the manager may be anyone in
 * the tenant (not limited to the caller's scope), so the "must be active" error and `managerName`
 * reveal the name/status of out-of-scope employees. The chain stays acyclic and, counting the moved
 * employee's own reports, at most 20 levels deep. Callers hold the employees lock.
 */
async function validateManager(tx: Tx, tenantId: string, managerId: string, employeeId?: string): Promise<void> {
  if (managerId === employeeId) throw new ConflictError("MANAGER_CYCLE", "An employee cannot manage themself");
  if (!(await isActiveEmployee(tx, managerId))) throw fieldError("managerEmployeeId", "Manager must be an active employee");
  const chain = await managerChainFrom(tx, tenantId, managerId);
  if (employeeId && chain.includes(employeeId)) {
    throw new ConflictError("MANAGER_CYCLE", "This manager assignment would create a reporting loop");
  }
  const below = employeeId ? await subtreeDepth(tx, tenantId, employeeId) : 0;
  if (chain.length + below > MAX_MANAGER_DEPTH) {
    throw new ConflictError("MANAGER_DEPTH", `The reporting chain may be at most ${MAX_MANAGER_DEPTH} levels deep`);
  }
}

const asId = (id: string): string => {
  if (!z.uuid().safeParse(id).success) throw notFound();
  return id;
};

/** Needs `hrm.employee.read`; rows outside the caller's scope never appear. */
export async function listEmployees(
  ctx: RequestContext,
  query: unknown,
  db: Db = getAppDb(),
): Promise<{ rows: EmployeeSummary[]; total: number }> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, READ);
  const q = parseOrThrow(employeeQuerySchema, query ?? {});
  const pageSize = Math.min(q.pageSize ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
  const page = q.page ?? 1;
  return withTenant(
    ctx.tenantId,
    (tx) =>
      listEmployeeRows(tx, ctx, READ, q, { limit: pageSize, offset: (page - 1) * pageSize }),
    db,
  );
}

/** Needs `hrm.employee.read`; out-of-scope or other-tenant ids are `NotFoundError`. */
export async function getEmployee(ctx: RequestContext, id: string, db: Db = getAppDb()): Promise<EmployeeDetail> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, READ);
  asId(id);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const row = await findEmployeeInScope(tx, ctx, READ, id);
      if (!row) throw notFound();
      return toDetail(tx, ctx, row);
    },
    db,
  );
}

export async function createEmployee(ctx: RequestContext, input: unknown, db: Db = getAppDb()): Promise<EmployeeDetail> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, CREATE);
  const data = parseOrThrow(employeeCreateSchema, input);
  requireSensitivePermission(ctx, data);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "employees");
      validateDates(data, todayIn(await tenantTimezone(tx, ctx.tenantId)));
      await validateRefs(tx, ctx.tenantId, data);
      if (data.managerEmployeeId) await validateManager(tx, ctx.tenantId, data.managerEmployeeId);
      if (data.nic && (await nicTaken(tx, data.nic))) throw new ConflictError("NIC_TAKEN", "This NIC is already registered");
      if (data.email && (await emailTaken(tx, data.email))) throw emailTakenError();

      let employeeNo = data.employeeNo;
      if (employeeNo) {
        if (await employeeNoTaken(tx, employeeNo)) throw new ConflictError("EMPLOYEE_NO_TAKEN", "This employee number is already in use");
      } else {
        // A custom number may have claimed a number the counter has not reached yet: skip taken ones.
        for (let i = 0; i < 1000; i++) {
          const candidate = await nextEmployeeNumber(tx, ctx.tenantId);
          if (!(await employeeNoTaken(tx, candidate))) {
            employeeNo = candidate;
            break;
          }
        }
        if (!employeeNo) throw new ConflictError("EMPLOYEE_NO_TAKEN", "Could not generate an employee number");
      }

      const limit = await planEmployeeLimit(tx, ctx.tenantId);
      if (limit !== null && (await countActiveEmployees(tx)) >= limit) {
        throw new ConflictError("PLAN_LIMIT", "Your plan's employee limit has been reached");
      }

      const id = newId();
      const row = await insertEmployee(tx, {
        id,
        tenantId: ctx.tenantId,
        employeeNo,
        firstName: data.firstName,
        lastName: data.lastName,
        fullName: `${data.firstName} ${data.lastName}`,
        email: data.email ?? null,
        phone: data.phone ?? null,
        address: data.address ?? null,
        gender: data.gender ?? null,
        maritalStatus: data.maritalStatus ?? null,
        departmentId: data.departmentId ?? null,
        designationId: data.designationId ?? null,
        branchId: data.branchId ?? null,
        managerEmployeeId: data.managerEmployeeId ?? null,
        employmentType: data.employmentType,
        joinedOn: data.joinedOn,
        probationEndsOn: data.probationEndsOn ?? null,
        nic: data.nic ?? null,
        dob: data.dob ?? null,
        bankName: data.bankName ?? null,
        bankBranch: data.bankBranch ?? null,
        bankAccountNo: data.bankAccountNo ? encryptField(data.bankAccountNo, { aad: aad(ctx.tenantId, id) }) : null,
      });
      await insertHistory(tx, {
        tenantId: ctx.tenantId,
        employeeId: id,
        effectiveOn: row.joinedOn,
        changeType: "join",
        from: null,
        to: {
          departmentId: row.departmentId,
          designationId: row.designationId,
          branchId: row.branchId,
          managerEmployeeId: row.managerEmployeeId,
          employmentType: row.employmentType,
        },
        createdBy: ctx.userId,
      });
      await publishEvent(tx, ctx.tenantId, "EmployeeJoined", { employeeId: id, joinedOn: row.joinedOn });
      await recordAudit(tx, ctx, { action: "employee.created", entityType: "employee", entityId: id, after: audited(row) });
      return toDetail(tx, ctx, row);
    },
    db,
  );
}

/**
 * Needs `hrm.employee.update` on the row's scope. `status`, `leftOn`, `confirmedOn` are not editable
 * here. History rows: designation -> promotion; department/branch/manager -> transfer; employment
 * type -> status; dated `opts.effectiveOn` (joined_on..today) or today.
 */
export async function updateEmployee(
  ctx: RequestContext,
  id: string,
  input: unknown,
  opts: { effectiveOn?: string } = {},
  db: Db = getAppDb(),
): Promise<EmployeeDetail> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, UPDATE);
  asId(id);
  const patch: EmployeeUpdateInput = parseOrThrow(employeeUpdateSchema, input);
  requireSensitivePermission(ctx, patch);
  const effectiveOnInput = opts.effectiveOn === undefined ? undefined : parseOrThrow(isoDate, opts.effectiveOn);

  let touchedContext = false;
  const result = await withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "employees");
      const before = await findEmployeeInScope(tx, ctx, UPDATE, id);
      if (!before) throw notFound();
      if (EXITED.includes(before.status)) throw new ConflictError("EMPLOYEE_EXITED", "This employee has left; the record is read-only");

      validateDates(
        {
          joinedOn: before.joinedOn,
          probationEndsOn: patch.probationEndsOn === undefined ? before.probationEndsOn : patch.probationEndsOn,
          dob: patch.dob,
        },
        todayIn(await tenantTimezone(tx, ctx.tenantId)),
      );
      await validateRefs(tx, ctx.tenantId, patch);
      if (patch.managerEmployeeId && patch.managerEmployeeId !== before.managerEmployeeId) {
        await validateManager(tx, ctx.tenantId, patch.managerEmployeeId, id);
      }
      if (patch.nic && (await nicTaken(tx, patch.nic, id))) throw new ConflictError("NIC_TAKEN", "This NIC is already registered");
      if (patch.email && patch.email.toLowerCase() !== before.email?.toLowerCase() && (await emailTaken(tx, patch.email, id))) {
        throw emailTakenError();
      }

      const { bankAccountNo, ...plain } = patch;
      const set: Record<string, unknown> = { ...plain };
      if (bankAccountNo !== undefined) {
        set.bankAccountNo = bankAccountNo === null ? null : encryptField(bankAccountNo, { aad: aad(ctx.tenantId, id) });
      }
      if (patch.firstName !== undefined || patch.lastName !== undefined) {
        set.fullName = `${patch.firstName ?? before.firstName} ${patch.lastName ?? before.lastName}`;
      }
      const after = await updateEmployeeRow(tx, id, set as Partial<EmployeeInsert>);

      const tz = await tenantTimezone(tx, ctx.tenantId);
      const today = todayIn(tz);
      if (effectiveOnInput !== undefined && (effectiveOnInput < after.joinedOn || effectiveOnInput > today)) {
        throw fieldError("effectiveOn", "Must be between the joining date and today");
      }
      const effectiveOn = effectiveOnInput ?? today;

      const changed = <K extends keyof EmployeeRow>(keys: K[]) =>
        keys.filter((k) => before[k] !== after[k]);
      const pick = (r: EmployeeRow, keys: (keyof EmployeeRow)[]) => Object.fromEntries(keys.map((k) => [k, r[k]]));
      const rows: { type: ChangeType; keys: (keyof EmployeeRow)[] }[] = [
        { type: "promotion", keys: changed(["designationId"]) },
        { type: "transfer", keys: changed(["departmentId", "branchId", "managerEmployeeId"]) },
        { type: "status", keys: changed(["employmentType"]) },
      ];
      for (const r of rows) {
        if (!r.keys.length) continue;
        await insertHistory(tx, {
          tenantId: ctx.tenantId,
          employeeId: id,
          effectiveOn,
          changeType: r.type,
          from: pick(before, r.keys),
          to: pick(after, r.keys),
          createdBy: ctx.userId,
        });
      }
      touchedContext = changed(["departmentId", "branchId", "managerEmployeeId"]).length > 0;

      // Field NAMES only (never values or ciphertext) so edits to bank/NIC/DOB leave a trace.
      const sensitiveChanged = SENSITIVE_INPUT_KEYS.filter((k) => {
        if (patch[k] === undefined) return false;
        if (k === "bankAccountNo") {
          const old = before.bankAccountNo ? decryptField(before.bankAccountNo, { aad: aad(ctx.tenantId, id) }) : null;
          return old !== patch.bankAccountNo;
        }
        return before[k] !== after[k];
      });
      await recordAudit(tx, ctx, {
        action: "employee.updated",
        entityType: "employee",
        entityId: id,
        before: { ...audited(before), sensitiveChanged: [] },
        after: { ...audited(after), sensitiveChanged },
      });
      return toDetail(tx, ctx, after);
    },
    db,
  );
  if (touchedContext) invalidateTenantCache(ctx.tenantId);
  return result;
}

/** Takes the employees lock first so a concurrent exit cannot interleave (employees -> photo order). */
async function editableEmployee(tx: Tx, ctx: RequestContext, id: string): Promise<EmployeeRow> {
  await lockTenantScope(tx, ctx.tenantId, "employees");
  const row = await findEmployeeInScope(tx, ctx, UPDATE, id);
  if (!row) throw notFound();
  if (EXITED.includes(row.status)) throw new ConflictError("EMPLOYEE_EXITED", "This employee has left; the record is read-only");
  return row;
}

/** Needs `hrm.employee.update` on the employee's scope. */
export async function addEmergencyContact(
  ctx: RequestContext,
  employeeId: string,
  input: unknown,
  db: Db = getAppDb(),
): Promise<EmergencyContact> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, UPDATE);
  asId(employeeId);
  const data = parseOrThrow(emergencyContactSchema, input);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await editableEmployee(tx, ctx, employeeId);
      const c = await insertEmergencyContact(tx, { tenantId: ctx.tenantId, employeeId, ...data });
      await recordAudit(tx, ctx, {
        action: "employee.emergency_contact_added",
        entityType: "employee",
        entityId: employeeId,
        after: { contactId: c.id, name: c.name, relationship: c.relationship },
      });
      return { id: c.id, name: c.name, relationship: c.relationship, phone: c.phone };
    },
    db,
  );
}

export async function removeEmergencyContact(
  ctx: RequestContext,
  employeeId: string,
  contactId: string,
  db: Db = getAppDb(),
): Promise<void> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, UPDATE);
  asId(employeeId);
  asId(contactId);
  await withTenant(
    ctx.tenantId,
    async (tx) => {
      await editableEmployee(tx, ctx, employeeId);
      const gone = await deleteEmergencyContact(tx, employeeId, contactId);
      if (!gone) throw new NotFoundError("Contact not found");
      await recordAudit(tx, ctx, {
        action: "employee.emergency_contact_removed",
        entityType: "employee",
        entityId: employeeId,
        before: { contactId, name: gone.name, relationship: gone.relationship },
      });
    },
    db,
  );
}

const EXIT_NOTE_TYPES: readonly ChangeType[] = ["exit", "status"];

/** Newest first. Needs `hrm.employee.read` on the employee's scope. */
export async function listEmploymentHistory(
  ctx: RequestContext,
  employeeId: string,
  db: Db = getAppDb(),
): Promise<HistoryEntry[]> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, READ);
  asId(employeeId);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      if (!(await findEmployeeInScope(tx, ctx, READ, employeeId))) throw notFound();
      const rows = await listHistoryRows(tx, employeeId);
      // Exit/status notes can hold a resignation or termination reason: lifecycle readers only.
      const showExitNotes = ctx.permissions.has("hrm.lifecycle.read");
      return rows.map((r) => ({
        id: r.id,
        effectiveOn: r.effectiveOn,
        changeType: r.changeType,
        from: r.from,
        to: r.to,
        note: showExitNotes || !EXIT_NOTE_TYPES.includes(r.changeType) ? r.note : null,
        createdAt: r.createdAt,
      }));
    },
    db,
  );
}
