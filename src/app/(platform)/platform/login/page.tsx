import type { Metadata } from "next";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { AuthHeading } from "@/components/forms/AuthCard";
import { platformLoginAction } from "./actions";

export const metadata: Metadata = { title: "Platform sign in" };

export default function PlatformLoginPage() {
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
