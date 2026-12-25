"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getAppDb, resolveSession, revokeSession } from "@/modules/core";
import { setTenantStatus } from "@/modules/platform";
import { runAction, type FormState } from "../../../_lib/actionResult";
import { formString } from "../../../_lib/form";
import {
  PLATFORM_LOGIN_PATH,
  clearPlatformCookie,
  getPlatformActorOrRedirect,
  getPlatformToken,
} from "../../../_lib/platformSession";

/** Actor comes from the platform cookie; the tenant id and target status are the only form inputs. */
export async function setTenantStatusAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const actor = await getPlatformActorOrRedirect();
  const tenantId = formString(fd, "tenantId", 64);
  const status = formString(fd, "status", 16);
  const reason = formString(fd, "reason", 1000);
  const r = await runAction(
    async () => {
      await setTenantStatus(
        getAppDb(),
        actor,
        tenantId,
        status as "active" | "suspended", // validated by the service (unknown values are rejected)
        reason,
      );
    },
    { values: { reason }, message: status === "suspended" ? "Tenant suspended." : "Tenant reactivated." },
  );
  if (r.ok) revalidatePath("/platform/tenants");
  return r;
}

export async function platformLogoutAction(): Promise<void> {
  const token = await getPlatformToken();
  if (token) {
    const s = await resolveSession(getAppDb(), token, { kind: "platform" });
    if (s) await revokeSession(getAppDb(), s.sessionId);
  }
  await clearPlatformCookie();
  redirect(PLATFORM_LOGIN_PATH);
}
