import { and, asc, eq, gte, lte, ne, sql } from "drizzle-orm";
import type { Tx } from "@/modules/core";
import { holidays, hrmSettings } from "../db/schema";

export type HolidayRow = {
  id: string;
  date: string;
  name: string;
  type: "public" | "mercantile" | "poya" | "company";
  createdAt: Date;
  updatedAt: Date;
};

const selection = {
  id: holidays.id,
  date: holidays.holidayDate,
  name: holidays.name,
  type: holidays.type,
  createdAt: holidays.createdAt,
  updatedAt: holidays.updatedAt,
};

/** Tenant-scoped (RLS): call inside `withTenant`. Ordered by date. */
export async function listHolidayRows(tx: Tx, from: string, to: string): Promise<HolidayRow[]> {
  return tx
    .select(selection)
    .from(holidays)
    .where(and(gte(holidays.holidayDate, from), lte(holidays.holidayDate, to)))
    .orderBy(asc(holidays.holidayDate), asc(sql`lower(${holidays.name})`), asc(holidays.id));
}

export async function findHolidayRow(tx: Tx, id: string): Promise<HolidayRow | undefined> {
  const [r] = await tx.select(selection).from(holidays).where(eq(holidays.id, id));
  return r;
}

export async function holidayExists(tx: Tx, date: string, name: string, exceptId?: string): Promise<boolean> {
  const where = and(eq(holidays.holidayDate, date), sql`lower(${holidays.name}) = lower(${name})`, exceptId ? ne(holidays.id, exceptId) : undefined);
  const [r] = await tx.select({ id: holidays.id }).from(holidays).where(where).limit(1);
  return !!r;
}

export async function insertHolidayRow(
  tx: Tx,
  v: { tenantId: string; date: string; name: string; type: HolidayRow["type"] },
): Promise<string> {
  const [r] = await tx
    .insert(holidays)
    .values({ tenantId: v.tenantId, holidayDate: v.date, name: v.name, type: v.type })
    .returning({ id: holidays.id });
  return r!.id;
}

/** Idempotent insert (unique on tenant, date, lower(name)); returns the new id or null when it already existed. */
export async function insertHolidayIfAbsent(
  tx: Tx,
  v: { tenantId: string; date: string; name: string; type: HolidayRow["type"] },
): Promise<string | null> {
  const [r] = await tx
    .insert(holidays)
    .values({ tenantId: v.tenantId, holidayDate: v.date, name: v.name, type: v.type })
    .onConflictDoNothing()
    .returning({ id: holidays.id });
  return r?.id ?? null;
}

export async function updateHolidayRow(
  tx: Tx,
  tenantId: string,
  id: string,
  patch: { date?: string; name?: string; type?: HolidayRow["type"] },
): Promise<void> {
  await tx
    .update(holidays)
    .set({
      ...(patch.date !== undefined ? { holidayDate: patch.date } : {}),
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.type !== undefined ? { type: patch.type } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(holidays.tenantId, tenantId), eq(holidays.id, id)));
}

export async function deleteHolidayRow(tx: Tx, tenantId: string, id: string): Promise<void> {
  await tx.delete(holidays).where(and(eq(holidays.tenantId, tenantId), eq(holidays.id, id)));
}

/** Holiday dates in `from..to` inclusive (one query). */
export async function loadHolidayDatesInRange(tx: Tx, from: string, to: string): Promise<Set<string>> {
  const rows = await tx
    .select({ d: holidays.holidayDate })
    .from(holidays)
    .where(and(gte(holidays.holidayDate, from), lte(holidays.holidayDate, to)));
  return new Set(rows.map((r) => r.d));
}

/** The tenant's weekly-off ISO weekdays; {6,7} when no settings row exists yet. */
export async function loadWeeklyOffDays(tx: Tx, tenantId: string): Promise<number[]> {
  const [r] = await tx.select({ d: hrmSettings.weeklyOffDays }).from(hrmSettings).where(eq(hrmSettings.tenantId, tenantId));
  return r ? r.d.map(Number) : [6, 7];
}
