"use server";

import { revalidatePath } from "next/cache";
import { disableMember, getMailer, inviteUser, setMemberRoles } from "@/modules/core";
import { runAction, type ActionResult, type FormState } from "../../../_lib/actionResult";
import { friendlyFailure } from "../../../_lib/errorMessages";
import { formString } from "../../../_lib/form";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";

const roleIdsOf = (fd: FormData): string[] =>
  fd.getAll("roleIds").filter((v): v is string => typeof v === "string").slice(0, 50);

export async function inviteAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const email = formString(fd, "email", 400).trim();
  const roleIds = roleIdsOf(fd);
  const r = await runAction(
    async () => {
      await inviteUser(ctx, getMailer(), { email, roleIds });
    },
    { values: { email }, message: `Invitation sent to ${email}.` },
  );
  if (r.ok) revalidatePath("/settings/users");
  return friendlyFailure(r);
}

export async function setRolesAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const ctx = await getCtxOrRedirect();
  const membershipId = formString(fd, "membershipId", 64);
  const roleIds = roleIdsOf(fd);
  const r = await runAction(
    async () => {
      await setMemberRoles(ctx, membershipId, roleIds);
    },
    { message: "Roles updated." },
  );
  if (r.ok) revalidatePath("/settings/users");
  return friendlyFailure(r);
}

/** Called from a ConfirmDialog (client), so it returns an ActionResult instead of a FormState. */
export async function disableMemberAction(membershipId: string): Promise<ActionResult> {
  const ctx = await getCtxOrRedirect();
  const r = await runAction<undefined>(async () => {
    await disableMember(ctx, String(membershipId).slice(0, 64));
  });
  if (r.ok) revalidatePath("/settings/users");
  return friendlyFailure(r);
}
