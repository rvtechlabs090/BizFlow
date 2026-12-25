import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { AuthHeading, Notice } from "@/components/forms/AuthCard";
import { firstParam } from "../../_lib/form";
import { resetPasswordAction } from "./actions";

export const metadata: Metadata = { title: "Choose a new password" };

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = firstParam((await searchParams).token);
  if (!token) {
    return (
      <>
        <AuthHeading title="Choose a new password" />
        <Notice title="This reset link is invalid or has expired." tone="error">
          <Link href="/forgot-password" className="text-primary underline-offset-4 hover:underline">
            Request a new link
          </Link>
        </Notice>
      </>
    );
  }
  return (
    <>
      <AuthHeading title="Choose a new password" description="You will be signed out everywhere after changing it." />
      <ActionForm action={resetPasswordAction} submitLabel="Change password" pendingLabel="Saving..." hidden={{ token }}>
        <FormField
          name="password"
          label="New password"
          type="password"
          autoComplete="new-password"
          required
          hint="At least 10 characters. Avoid common passwords."
        />
      </ActionForm>
    </>
  );
}
