"use server";

import { getAppDb, getMailer, registerUser } from "@/modules/core";
import { runAction, type FormState } from "../../_lib/actionResult";
import { formString } from "../../_lib/form";
import { getRequestMeta } from "../../_lib/request";

/** Always answers the same way for valid input (whether or not the email already exists). */
export async function registerAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const name = formString(formData, "name", 200);
  const email = formString(formData, "email", 400);
  const password = formString(formData, "password", 1024);
  const meta = await getRequestMeta();
  return runAction(
    async () => {
      await registerUser(getAppDb(), getMailer(), { name, email, password, ip: meta.ip });
    },
    { values: { name, email } },
  );
}
