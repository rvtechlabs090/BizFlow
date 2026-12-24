"use server";

import { getAppDb, getMailer, requestPasswordReset } from "@/modules/core";
import { runAction, type FormState } from "../../_lib/actionResult";
import { formString } from "../../_lib/form";
import { getRequestMeta } from "../../_lib/request";

/** Same response whether or not the account exists. Only throttling can differ (by attempted email, not by account). */
export async function forgotPasswordAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const email = formString(formData, "email", 400);
  const meta = await getRequestMeta();
  return runAction(
    async () => {
      await requestPasswordReset(getAppDb(), getMailer(), email, meta.ip);
    },
    { values: { email } },
  );
}
