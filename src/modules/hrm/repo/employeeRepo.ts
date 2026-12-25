import { and, asc, count, eq, ilike, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { scopeFilterFor, type RequestContext, type Tx } from "@/modules/core";
import { departments, designations } from "../db/schema/org";
import { employeeEmergencyContacts, employees } from "../db/schema/people";
import { hrmCounters } from "../db/schema/counters";

export type EmployeeRow = typeof employees.$inferSelect;
export type EmployeeInsert = typeof employees.$inferInsert;
export type EmergencyContactRow = typeof employeeEmergencyContacts.$inferSelect;

export type SummaryRow = {
  id: string;
  employeeNo: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  departmentId: string | null;
  departmentName: string | null;
  designationId: string | null;
  designationTitle: string | null;
  branchId: string | null;
  employmentType: EmployeeRow["employmentType"];
  status: EmployeeRow["status"];
  joinedOn: string;
  photoFileId: string | null;
};

export const ACTIVE_STATUSES = ["active", "on_notice"] as const;

/** Row filter for the caller's scope on `code` (undefined = all). Fails closed. */
const scopeWhere = (ctx: RequestContext, code: string): SQL | undefined =>
  scopeFilterFor(ctx, code, {
    employeeId: employees.id,
    departmentId: employees.departmentId,
    branchId: employees.branchId,
  });

/** Atomic per-tenant counter; `EMP-0001` style. Callers hold the employees lock. */
export async function nextEmployeeNumber(tx: Tx, tenantId: string): Promise<string> {
  const [r] = await tx
    .insert(hrmCounters)
    .values({ tenantId, key: "employee_no", value: 1 })
    .onConflictDoUpdate({
      target: [hrmCounters.tenantId, hrmCounters.key],
      set: { value: sql`${hrmCounters.value} + 1`, updatedAt: new Date() },
    })
    .returning({ value: hrmCounters.value });
  return `EMP-${String(r!.value).padStart(4, "0")}`;
}

export async function employeeNoTaken(tx: Tx, employeeNo: string): Promise<boolean> {
  const [r] = await tx.select({ id: employees.id }).from(employees).where(eq(employees.employeeNo, employeeNo)).limit(1);
  return !!r;
}

/** Case-insensitive NIC lookup (matches the unique index). */
export async function nicTaken(tx: Tx, nic: string, exceptId?: string): Promise<boolean> {
  const [r] = await tx
    .select({ id: employees.id })
    .from(employees)
    .where(and(sql`lower(${employees.nic}) = lower(${nic})`, exceptId ? ne(employees.id, exceptId) : undefined))
    .limit(1);
  return !!r;
}

export async function insertEmployee(tx: Tx, row: EmployeeInsert): Promise<EmployeeRow> {
  const [r] = await tx.insert(employees).values(row).returning();
  return r!;
}

export async function updateEmployeeRow(tx: Tx, id: string, patch: Partial<EmployeeInsert>): Promise<EmployeeRow> {
  const [r] = await tx
    .update(employees)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(employees.id, id))
    .returning();
  return r!;
}

/** The employee if it exists in the tenant (RLS) and inside the caller's scope on `code`. */
export async function findEmployeeInScope(
  tx: Tx,
  ctx: RequestContext,
  code: string,
  id: string,
): Promise<EmployeeRow | undefined> {
  const [r] = await tx
    .select()
    .from(employees)
    .where(and(eq(employees.id, id), scopeWhere(ctx, code)));
  return r;
}

export async function findEmployee(tx: Tx, id: string): Promise<EmployeeRow | undefined> {
  const [r] = await tx.select().from(employees).where(eq(employees.id, id));
  return r;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export type ListFilter = {
  search?: string;
  departmentId?: string;
  designationId?: string;
  branchId?: string;
  status?: string;
};

export async function listEmployeeRows(
  tx: Tx,
  ctx: RequestContext,
  code: string,
  f: ListFilter,
  page: { limit: number; offset: number },
): Promise<{ rows: SummaryRow[]; total: number }> {
  const like = f.search ? `%${escapeLike(f.search)}%` : undefined;
  const where = and(
    scopeWhere(ctx, code),
    f.departmentId ? eq(employees.departmentId, f.departmentId) : undefined,
    f.designationId ? eq(employees.designationId, f.designationId) : undefined,
    f.branchId ? eq(employees.branchId, f.branchId) : undefined,
    f.status ? eq(employees.status, f.status as EmployeeRow["status"]) : undefined,
    like
      ? or(
          ilike(employees.employeeNo, like),
          ilike(employees.fullName, like),
          ilike(employees.email, like),
          ilike(employees.phone, like),
        )
      : undefined,
  );
  const [c] = await tx.select({ n: count() }).from(employees).where(where);
  const rows = await tx
    .select({
      id: employees.id,
      employeeNo: employees.employeeNo,
      fullName: employees.fullName,
      email: employees.email,
      phone: employees.phone,
      departmentId: employees.departmentId,
      departmentName: departments.name,
      designationId: employees.designationId,
      designationTitle: designations.title,
      branchId: employees.branchId,
      employmentType: employees.employmentType,
      status: employees.status,
      joinedOn: employees.joinedOn,
      photoFileId: employees.photoFileId,
    })
    .from(employees)
    .leftJoin(departments, and(eq(departments.tenantId, employees.tenantId), eq(departments.id, employees.departmentId)))
    .leftJoin(
      designations,
      and(eq(designations.tenantId, employees.tenantId), eq(designations.id, employees.designationId)),
    )
    .where(where)
    .orderBy(asc(employees.employeeNo), asc(employees.id))
    .limit(page.limit)
    .offset(page.offset);
  return { rows, total: c?.n ?? 0 };
}

export async function departmentName(tx: Tx, id: string): Promise<string | null> {
  const [r] = await tx.select({ n: departments.name }).from(departments).where(eq(departments.id, id));
  return r?.n ?? null;
}
export async function designationTitle(tx: Tx, id: string): Promise<string | null> {
  const [r] = await tx.select({ n: designations.title }).from(designations).where(eq(designations.id, id));
  return r?.n ?? null;
}
export async function employeeName(tx: Tx, id: string): Promise<string | null> {
  const [r] = await tx.select({ n: employees.fullName }).from(employees).where(eq(employees.id, id));
  return r?.n ?? null;
}

export async function departmentExists(tx: Tx, id: string): Promise<boolean> {
  const [r] = await tx.select({ id: departments.id }).from(departments).where(eq(departments.id, id));
  return !!r;
}
export async function designationExists(tx: Tx, id: string): Promise<boolean> {
  const [r] = await tx.select({ id: designations.id }).from(designations).where(eq(designations.id, id));
  return !!r;
}
/** `branches` is a core table: hrm queries it by name only (no schema import). */
export async function branchExists(tx: Tx, tenantId: string, id: string): Promise<boolean> {
  const r = await tx.execute(sql`select 1 from branches where tenant_id = ${tenantId} and id = ${id} limit 1`);
  return r.rows.length > 0;
}

export async function branchName(tx: Tx, tenantId: string, id: string): Promise<string | null> {
  const r = await tx.execute(sql`select name from branches where tenant_id = ${tenantId} and id = ${id} limit 1`);
  const name = (r.rows[0] as { name?: unknown } | undefined)?.name;
  return typeof name === "string" ? name : null;
}

/** Case-insensitive email lookup (the same rule the import applies). */
export async function emailTaken(tx: Tx, email: string, exceptId?: string): Promise<boolean> {
  const [r] = await tx
    .select({ id: employees.id })
    .from(employees)
    .where(and(sql`lower(${employees.email}) = lower(${email})`, exceptId ? ne(employees.id, exceptId) : undefined))
    .limit(1);
  return !!r;
}

export async function isActiveEmployee(tx: Tx, id: string): Promise<boolean> {
  const [r] = await tx
    .select({ id: employees.id })
    .from(employees)
    .where(and(eq(employees.id, id), inArray(employees.status, [...ACTIVE_STATUSES])));
  return !!r;
}

/** Ids from `managerId` upward through manager links (nearest first), capped at 25 rows. */
export async function managerChainFrom(tx: Tx, tenantId: string, managerId: string): Promise<string[]> {
  const r = await tx.execute(sql`
    with recursive chain(id, manager_id, depth) as (
      select id, manager_employee_id, 1 from employees where tenant_id = ${tenantId} and id = ${managerId}
      union all
      select e.id, e.manager_employee_id, c.depth + 1
      from employees e join chain c on e.id = c.manager_id
      where e.tenant_id = ${tenantId} and c.depth < 25
    )
    select id from chain order by depth`);
  return (r.rows as { id: string }[]).map((x) => x.id);
}

/** Deepest level below `employeeId` through manager links (0 = no reports), capped at 21. */
export async function subtreeDepth(tx: Tx, tenantId: string, employeeId: string): Promise<number> {
  const r = await tx.execute(sql`
    with recursive sub(id, depth) as (
      select id, 0 from employees where tenant_id = ${tenantId} and id = ${employeeId}
      union all
      select e.id, s.depth + 1 from employees e join sub s on e.manager_employee_id = s.id
      where e.tenant_id = ${tenantId} and s.depth < 21
    )
    select coalesce(max(depth), 0)::int as d from sub`);
  return (r.rows[0] as { d: number }).d;
}

export async function countActiveEmployees(tx: Tx): Promise<number> {
  const [r] = await tx
    .select({ n: count() })
    .from(employees)
    .where(inArray(employees.status, [...ACTIVE_STATUSES]));
  return r?.n ?? 0;
}

/** `plans.max_employees` of the tenant's current subscription (null = unlimited / no plan). */
export async function planEmployeeLimit(tx: Tx, tenantId: string): Promise<number | null> {
  const r = await tx.execute(sql`
    select p.max_employees as max
    from subscriptions s join plans p on p.id = s.plan_id
    where s.tenant_id = ${tenantId}
    order by s.created_at desc, s.id desc limit 1`);
  const v = (r.rows[0] as { max: number | null } | undefined)?.max;
  return v ?? null;
}

export async function tenantTimezone(tx: Tx, tenantId: string): Promise<string> {
  const r = await tx.execute(sql`select timezone from tenants where id = ${tenantId}`);
  return (r.rows[0] as { timezone: string } | undefined)?.timezone ?? "Asia/Colombo";
}

export async function linkedMembershipId(tx: Tx, tenantId: string, employeeId: string): Promise<string | null> {
  const r = await tx.execute(
    sql`select id from memberships where tenant_id = ${tenantId} and employee_id = ${employeeId} limit 1`,
  );
  return (r.rows[0] as { id: string } | undefined)?.id ?? null;
}

/**
 * Pending invitations that carry this employee's id stop linking on acceptance (the invite itself stays
 * valid). Raw SQL on core's table, like the other cross-module reads here. Returns how many changed.
 */
export async function detachPendingInvitations(tx: Tx, tenantId: string, employeeId: string): Promise<number> {
  const r = await tx.execute(
    sql`update invitations set employee_id = null, updated_at = now()
        where tenant_id = ${tenantId} and employee_id = ${employeeId} and accepted_at is null`,
  );
  return r.rowCount ?? 0;
}

export async function listEmergencyContacts(tx: Tx, employeeId: string): Promise<EmergencyContactRow[]> {
  return tx
    .select()
    .from(employeeEmergencyContacts)
    .where(eq(employeeEmergencyContacts.employeeId, employeeId))
    .orderBy(asc(employeeEmergencyContacts.createdAt), asc(employeeEmergencyContacts.id));
}

export async function insertEmergencyContact(
  tx: Tx,
  row: { tenantId: string; employeeId: string; name: string; relationship: string; phone: string },
): Promise<EmergencyContactRow> {
  const [r] = await tx.insert(employeeEmergencyContacts).values(row).returning();
  return r!;
}

export async function deleteEmergencyContact(tx: Tx, employeeId: string, contactId: string): Promise<EmergencyContactRow | undefined> {
  const [r] = await tx
    .delete(employeeEmergencyContacts)
    .where(and(eq(employeeEmergencyContacts.id, contactId), eq(employeeEmergencyContacts.employeeId, employeeId)))
    .returning();
  return r;
}
