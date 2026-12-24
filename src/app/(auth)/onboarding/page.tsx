import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { AuthHeading } from "@/components/forms/AuthCard";
import { getAppDb, getSessionInfo } from "@/modules/core";
import { getSessionToken } from "../../_lib/session";
import { createBusinessAction } from "./actions";

export const metadata: Metadata = { title: "Create your business" };

export default async function OnboardingPage() {
  const info = await getSessionInfo(getAppDb(), await getSessionToken());
  if (!info) redirect("/login");
  if (info.workspaces.length > 0) redirect(info.activeTenantId ? "/dashboard" : "/select-workspace");
  return (
    <>
      <AuthHeading title="Create your business" description="Give your business a name. You can change it later and invite your team afterwards." />
      <ActionForm action={createBusinessAction} submitLabel="Create business" pendingLabel="Creating...">
        <FormField name="name" label="Business name" autoComplete="organization" required maxLength={120} />
      </ActionForm>
    </>
  );
}
