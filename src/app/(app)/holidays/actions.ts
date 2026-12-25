"use server";

import { revalidatePath } from "next/cache";
import { createHoliday, deleteHoliday, seedHolidayTemplate, updateHoliday } from "@/modules/hrm";
import { runAction, type ActionResult, type FormState } from "../../_lib/actionResult";
import { friendlyFailure } from "../../_lib/errorMessages";
import { formString } from "../../_lib/form";
import { getCtxOrRedirect } from "../../_lib/getCtxOrRedirect";

function holidayInput(fd: FormData) {
  const date = formString(fd, "date", 20).trim();
  const name = formString(fd, "name", 300).trim();
  const type = formString(fd, "type", 30);
  return { values: { date, name, type }, input: { date, name, type } };
}

export async function createHolidayAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const { values, input } = holidayInput(fd);
  const r = await runAction(
    async () => {
      await createHoliday(ctx, input);
    },
    { values, message: "Holiday added." },
  );
  if (r.ok) revalidatePath("/holidays");
  return friendlyFailure(r);
}

export async function updateHolidayAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const holidayId = formString(fd, "holidayId", 64);
  const { values, input } = holidayInput(fd);
  const r = await runAction(
    async () => {
      await updateHoliday(ctx, holidayId, input);
    },
    { values, message: "Holiday updated." },
  );
  if (r.ok) revalidatePath("/holidays");
  return friendlyFailure(r);
}

/** Called from a ConfirmDialog (client), so it returns an ActionResult instead of a FormState. */
export async function deleteHolidayAction(holidayId: string): Promise<ActionResult> {
  const ctx = await getCtxOrRedirect();
  const r = await runAction<undefined>(async () => {
    await deleteHoliday(ctx, String(holidayId).slice(0, 64));
  });
  if (r.ok) revalidatePath("/holidays");
  return friendlyFailure(r);
}

export async function seedTemplateAction(year: number): Promise<ActionResult<{ created: number }>> {
  const ctx = await getCtxOrRedirect();
  const r = await runAction<{ created: number }>(async () => seedHolidayTemplate(ctx, Number(year)));
  if (r.ok) revalidatePath("/holidays");
  return friendlyFailure(r);
}
