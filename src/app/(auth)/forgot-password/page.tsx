import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { AuthHeading, Notice } from "@/components/forms/AuthCard";
import { forgotPasswordAction } from "./actions";

export const metadata: Metadata = { title: "Reset your password" };

export default function ForgotPasswordPage() {
  return (
    <>
      <AuthHeading title="Reset your password" description="Enter your email and we will send a reset link if an account exists." />
      <ActionForm
        action={forgotPasswordAction}
        submitLabel="Send reset link"
        pendingLabel="Sending..."
        success={
          <Notice title="Check your email">
            If an account exists for that address, a password reset link is on its way. It is valid for one hour.
          </Notice>
        }
        footer={
          <p className="text-center text-sm">
            <Link href="/login" className="text-primary underline-offset-4 hover:underline">
              Back to sign in
            </Link>
          </p>
        }
      >
        <FormField name="email" label="Email" type="email" autoComplete="email" required />
      </ActionForm>
    </>
  );
}
