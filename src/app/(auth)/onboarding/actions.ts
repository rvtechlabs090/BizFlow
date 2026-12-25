"use server";

import { redirect } from "next/navigation";
import { createBusiness, getAppDb, getSessionInfo, setActiveTenant } from "@/modules/core";
import { RateLimitedError } from "@/lib/errors";
import { friendlyMessage } from "../../_lib/errorMessages";
import { toActionFailure, type FormState } from "../../_lib/actionResult";
import { formString } from "../../_lib/form";
import { getRequestMeta } from "../../_lib/request";
import { getSessionToken } from "../../_lib/session";

/** Creates the caller's business (starter plan, trial), makes it the active workspace and opens the dashboard. */
export async function createBusinessAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const name = formString(formData, "name", 300);
  const info = await getSessionInfo(getAppDb(), await getSessionToken());
  if (!info) redirect("/login");
  const meta = await getRequestMeta();
  try {
    const { tenantId } = await createBusiness(getAppDb(), {
      userId: info.userId,
      name,
      ip: meta.ip,
      requestId: meta.requestId,
    });
    await setActiveTenant(getAppDb(), info.sessionId, tenantId);
  } catch (err) {
    if (err instanceof RateLimitedError) {
      return {
        ok: false,
        message: friendlyMessage("CREATE_BUSINESS_RATE_LIMITED")!,
        code: "CREATE_BUSINESS_RATE_LIMITED",
        values: { name },
      };
    }
    const failure = toActionFailure(err);
    if (!failure) throw err;
    return { ...failure, values: { name } };
  }
  redirect("/dashboard");
}
