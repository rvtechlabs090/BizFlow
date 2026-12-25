import type { Tx } from "@/modules/core";
import { hrmSettings } from "../db/schema";

export const DEFAULT_WEEKLY_OFF_DAYS = [6, 7];

/** Tenant-scoped (RLS). No row yet means the defaults. */
export async function readWeeklyOffDays(tx: Tx): Promise<number[]> {
  const [r] = await tx.select({ d: hrmSettings.weeklyOffDays }).from(hrmSettings).limit(1);
  return r ? [...r.d] : [...DEFAULT_WEEKLY_OFF_DAYS];
}

export async function writeWeeklyOffDays(tx: Tx, tenantId: string, days: number[]): Promise<void> {
  await tx
    .insert(hrmSettings)
    .values({ tenantId, weeklyOffDays: days })
    .onConflictDoUpdate({ target: hrmSettings.tenantId, set: { weeklyOffDays: days, updatedAt: new Date() } });
}
