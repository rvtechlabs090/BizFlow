import type { Metadata } from "next";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { AuthHeading } from "@/components/forms/AuthCard";
import { redirect } from "next/navigation";
import { UnauthenticatedError, ForbiddenError } from "@/lib/errors";
import { getAppDb } from "@/modules/core";
import { resolvePlatformActor } from "@/modules/platform";
import { getRequestMeta } from "../../../_lib/request";
import { getPlatformToken } from "../../../_lib/platformSession";
import { platformLoginAction } from "./actions";

export const metadata: Metadata = { title: "Platform sign in" };

export default async function PlatformLoginPage() {
  try {
    await resolvePlatformActor(getAppDb(), await getPlatformToken(), await getRequestMeta());
  } catch (err) {
    if (!(err instanceof UnauthenticatedError || err instanceof ForbiddenError)) throw err;
    return <LoginForm />;
  }
  redirect("/platform/tenants");
}

function LoginForm() {
  return (
    <div className="mx-auto mt-10 w-full max-w-md rounded-xl border bg-card p-6 shadow-sm sm:p-8">
      <AuthHeading title="Platform sign in" description="BizOS staff only." />
      <ActionForm action={platformLoginAction} submitLabel="Sign in" pendingLabel="Signing in...">
        <FormField name="email" label="Email" type="email" autoComplete="username" required />
        <FormField name="password" label="Password" type="password" autoComplete="current-password" required />
      </ActionForm>
    </div>
  );
}
