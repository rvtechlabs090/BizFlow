"use server";

import { redirect } from "next/navigation";
import { acceptInvitation, getAppDb } from "@/modules/core";
import { toActionFailure, type FormState } from "../../_lib/actionResult";
import { formString } from "../../_lib/form";
import { getRequestMeta } from "../../_lib/request";

export async function acceptInviteAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const token = formString(formData, "token", 600);
  const name = formString(formData, "name", 200).trim();
  const password = formString(formData, "password", 1024);
  const meta = await getRequestMeta();
  let ok: boolean;
  try {
    // Existing verified accounts leave both blank: they only gain the membership.
    ({ ok } = await acceptInvitation(
      getAppDb(),
      { token, name: name || undefined, password: password || undefined },
      undefined,
      { ip: meta.ip, requestId: meta.requestId },
    ));
  } catch (err) {
    const failure = toActionFailure(err);
    if (!failure) throw err;
    return { ...failure, values: { name } };
  }
  if (!ok) return { ok: false, message: "This invitation is invalid or has expired." };
  redirect("/login?invited=1");
}
