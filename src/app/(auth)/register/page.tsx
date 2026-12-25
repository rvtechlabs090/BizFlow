import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { AuthHeading, Notice } from "@/components/forms/AuthCard";
import { redirectIfAuthenticated } from "../../_lib/landing";
import { registerAction } from "./actions";

export const metadata: Metadata = { title: "Create account" };

export default async function RegisterPage() {
  await redirectIfAuthenticated();
  return (
    <>
      <AuthHeading title="Create your account" description="Start your BizOS trial. You will create your business after verifying your email." />
      <ActionForm
        action={registerAction}
        submitLabel="Create account"
        pendingLabel="Creating account..."
        success={
          <Notice title="Check your email">
            If the address can be used, we have sent a message with a link to verify it. The link is
            valid for 24 hours. <Link href="/login" className="text-primary underline-offset-4 hover:underline">Back to sign in</Link>
          </Notice>
        }
        footer={
          <p className="text-center text-sm text-muted-foreground">
            Already have an account?{" "}
            <Link href="/login" className="text-primary underline-offset-4 hover:underline">
              Sign in
            </Link>
          </p>
        }
      >
        <FormField name="name" label="Full name" autoComplete="name" required maxLength={100} />
        <FormField name="email" label="Email" type="email" autoComplete="email" required />
        <FormField
          name="password"
          label="Password"
          type="password"
          autoComplete="new-password"
          required
          hint="At least 10 characters. Avoid common passwords."
        />
      </ActionForm>
    </>
  );
}
