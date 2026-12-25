import { and, eq } from "drizzle-orm";
import { auditLogs, outboxEvents } from "@/modules/core/db/schema";
import type { RequestContext } from "@/modules/core/tenancy/context";
import { approvalSteps, holidays, leaveBalances } from "@/modules/hrm/db/schema";
import { todayIn } from "@/modules/hrm/service/dates";
import * as lt from "@/modules/hrm/service/leaveTypes";
import { asTenant, type TestDatabase } from "./db";

const DAY = 86_400_000;
const ms = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
export const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => iso(ms(d) + n * DAY);
/** ISO weekday 1=Mon..7=Sun. */
export const weekday = (d: string) => {
  const w = new Date(ms(d)).getUTCDay();
  return w === 0 ? 7 : w;
};

/** Today in the default tenant timezone (tenants default to Asia/Colombo). */
export const today = () => todayIn("Asia/Colombo");

/**
 * `count` consecutive Mondays, all in one calendar year, the first at least a week ahead, all well inside
 * the 366-day horizon. Week i's working days are `mondays[i] + 0..4`.
 */
export function mondays(count: number): string[] {
  let start = addDays(today(), 7);
  while (weekday(start) !== 1) start = addDays(start, 1);
  const last = addDays(start, 7 * count + 4);
  if (last.slice(0, 4) !== start.slice(0, 4)) {
    start = `${Number(start.slice(0, 4)) + 1}-01-01`;
    while (weekday(start) !== 1) start = addDays(start, 1);
  }
  return Array.from({ length: count }, (_, i) => addDays(start, 7 * i));
}

/** The latest weekday strictly before today. */
export function lastWeekday(): string {
  let d = addDays(today(), -1);
  while (weekday(d) > 5) d = addDays(d, -1);
  return d;
}

/** The first Saturday at least a week ahead. */
export function nextSaturday(): string {
  let d = addDays(today(), 7);
  while (weekday(d) !== 6) d = addDays(d, 1);
  return d;
}

export async function mkHoliday(t: TestDatabase, tenantId: string, date: string, name = "Test holiday"): Promise<void> {
  await asTenant(t.migratorDb, tenantId, (tx) => tx.insert(holidays).values({ tenantId, holidayDate: date, name, type: "company" }));
}

/** Standard leave types for a tenant (created through the service as the owner). */
export async function mkLeaveTypes(owner: RequestContext, db: TestDatabase["appDb"]) {
  const annual = await lt.createLeaveType(owner, { name: "Annual", code: "ANN", annualDays: 5, halfDayAllowed: true }, db);
  const noHalf = await lt.createLeaveType(owner, { name: "Casual", code: "CAS", annualDays: 10 }, db);
  const unpaid = await lt.createLeaveType(owner, { name: "No pay", code: "NOPAY", paid: false, annualDays: 0, halfDayAllowed: true }, db);
  const negative = await lt.createLeaveType(owner, { name: "Advance", code: "ADV", annualDays: 1, allowNegative: true }, db);
  const inactive = await lt.createLeaveType(owner, { name: "Old", code: "OLD", annualDays: 10 }, db);
  await lt.deactivateLeaveType(owner, inactive.id, db);
  return { annual, noHalf, unpaid, negative, inactive };
}

export const auditRows = (t: TestDatabase, tenantId: string, entityId: string) =>
  asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(auditLogs).where(eq(auditLogs.entityId, entityId)));

export const outboxRows = async (t: TestDatabase, tenantId: string, type: string, requestId: string) =>
  (await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(outboxEvents).where(eq(outboxEvents.type, type)))).filter(
    (e) => (e.payload as { requestId?: string }).requestId === requestId,
  );

export const stepRows = (t: TestDatabase, tenantId: string, requestId: string) =>
  asTenant(t.migratorDb, tenantId, (tx) =>
    tx.select().from(approvalSteps).where(eq(approvalSteps.entityId, requestId)).orderBy(approvalSteps.stepNo),
  );

export const balanceRow = async (t: TestDatabase, tenantId: string, employeeId: string, leaveTypeId: string, year: number) => {
  const [r] = await asTenant(t.migratorDb, tenantId, (tx) =>
    tx
      .select()
      .from(leaveBalances)
      .where(and(eq(leaveBalances.employeeId, employeeId), eq(leaveBalances.leaveTypeId, leaveTypeId), eq(leaveBalances.year, year))),
  );
  return r && { entitled: Number(r.entitled), taken: Number(r.taken), adjusted: Number(r.adjusted), carried: Number(r.carried) };
};
