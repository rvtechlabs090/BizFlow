import { z } from "zod";
import { ConflictError, NotFoundError } from "@/lib/errors";
import { assertModule, assertPermission, getAppDb, recordAudit, withTenant, type Db, type RequestContext } from "@/modules/core";
import {
  deleteHolidayRow,
  findHolidayRow,
  holidayExists,
  insertHolidayIfAbsent,
  insertHolidayRow,
  listHolidayRows,
  updateHolidayRow,
  type HolidayRow,
} from "../repo/holidayRepo";
import { tenantTimezone } from "../repo/employeeRepo";
import { lockTenantScope } from "../repo/lock";
import { FIXED_HOLIDAY_TEMPLATE, holidayCreateSchema, holidayPatchSchema, holidayYearSchema } from "../validation/holidaySchemas";
import { parseOrThrow } from "../validation/orgSchemas";
import { todayIn } from "./dates";

export type Holiday = HolidayRow;

const audited = (h: HolidayRow) => ({ date: h.date, name: h.name, type: h.type });
const assertId = (id: string) => {
  if (!z.uuid().safeParse(id).success) throw new NotFoundError("Holiday not found");
};
const guard = (ctx: RequestContext, code: string) => {
  assertModule(ctx, "hrm");
  assertPermission(ctx, code);
};
const exists = () => new ConflictError("HOLIDAY_EXISTS", "A holiday with this date and name already exists");

/** Needs `hrm.holiday.read`. Holidays of a calendar year, ordered by date. */
export async function listHolidays(ctx: RequestContext, year: number, db: Db = getAppDb()): Promise<Holiday[]> {
  guard(ctx, "hrm.holiday.read");
  const y = parseOrThrow(z.object({ year: holidayYearSchema }), { year }).year;
  return withTenant(ctx.tenantId, (tx) => listHolidayRows(tx, `${y}-01-01`, `${y}-12-31`), db);
}

/** Needs `hrm.holiday.manage`. Date+name unique per tenant (case-insensitive). */
export async function createHoliday(ctx: RequestContext, input: unknown, db: Db = getAppDb()): Promise<Holiday> {
  guard(ctx, "hrm.holiday.manage");
  const data = parseOrThrow(holidayCreateSchema, input);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "holidays");
      if (await holidayExists(tx, data.date, data.name)) throw exists();
      const id = await insertHolidayRow(tx, { tenantId: ctx.tenantId, ...data });
      const row = (await findHolidayRow(tx, id))!;
      await recordAudit(tx, ctx, { action: "holiday.created", entityType: "holiday", entityId: id, after: audited(row) });
      return row;
    },
    db,
  );
}

/** Needs `hrm.holiday.manage`. Approved leave days are fixed and are not recomputed. */
export async function updateHoliday(ctx: RequestContext, id: string, input: unknown, db: Db = getAppDb()): Promise<Holiday> {
  guard(ctx, "hrm.holiday.manage");
  assertId(id);
  const patch = parseOrThrow(holidayPatchSchema, input);
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "holidays");
      const before = await findHolidayRow(tx, id);
      if (!before) throw new NotFoundError("Holiday not found");
      if (await holidayExists(tx, patch.date ?? before.date, patch.name ?? before.name, id)) throw exists();
      await updateHolidayRow(tx, ctx.tenantId, id, patch);
      const row = (await findHolidayRow(tx, id))!;
      await recordAudit(tx, ctx, {
        action: "holiday.updated",
        entityType: "holiday",
        entityId: id,
        before: audited(before),
        after: audited(row),
      });
      return row;
    },
    db,
  );
}

/** Needs `hrm.holiday.manage`. Does not recompute approved leave that spans the date (HR can cancel and re-apply). */
export async function deleteHoliday(ctx: RequestContext, id: string, db: Db = getAppDb()): Promise<void> {
  guard(ctx, "hrm.holiday.manage");
  assertId(id);
  await withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "holidays");
      const before = await findHolidayRow(tx, id);
      if (!before) throw new NotFoundError("Holiday not found");
      await deleteHolidayRow(tx, ctx.tenantId, id);
      await recordAudit(tx, ctx, { action: "holiday.deleted", entityType: "holiday", entityId: id, before: audited(before) });
    },
    db,
  );
}

/** Needs `hrm.holiday.manage`. Adds the fixed-date public holidays of `year` that are missing; idempotent. */
export async function seedHolidayTemplate(ctx: RequestContext, year: number, db: Db = getAppDb()): Promise<{ created: number }> {
  guard(ctx, "hrm.holiday.manage");
  const y = parseOrThrow(z.object({ year: holidayYearSchema }), { year }).year;
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "holidays");
      let created = 0;
      for (const h of FIXED_HOLIDAY_TEMPLATE) {
        const date = `${y}-${String(h.month).padStart(2, "0")}-${String(h.day).padStart(2, "0")}`;
        const id = await insertHolidayIfAbsent(tx, { tenantId: ctx.tenantId, date, name: h.name, type: "public" });
        if (id) {
          created++;
          await recordAudit(tx, ctx, {
            action: "holiday.created",
            entityType: "holiday",
            entityId: id,
            after: { date, name: h.name, type: "public", source: "template" },
          });
        }
      }
      return { created };
    },
    db,
  );
}

/** Needs `hrm.holiday.read`. The current calendar year in the tenant's time zone (default for the calendar page). */
export async function currentHolidayYear(ctx: RequestContext, db: Db = getAppDb()): Promise<number> {
  guard(ctx, "hrm.holiday.read");
  const today = await withTenant(ctx.tenantId, async (tx) => todayIn(await tenantTimezone(tx, ctx.tenantId)), db);
  return Number(today.slice(0, 4));
}
