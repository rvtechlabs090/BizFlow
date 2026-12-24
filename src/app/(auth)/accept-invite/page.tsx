import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { AuthHeading, Notice } from "@/components/forms/AuthCard";
import { firstParam } from "../../_lib/form";
import { acceptInviteAction } from "./actions";

export const metadata: Metadata = { title: "Accept invitation" };

export default async function AcceptInvitePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = firstParam((await searchParams).token);
  if (!token) {
    return (
      <>
        <AuthHeading title="Accept invitation" />
        <Notice title="This invitation is invalid or has expired." tone="error">
          Ask the person who invited you to send a new one, or{" "}
          <Link href="/login" className="text-primary underline-offset-4 hover:underline">
            sign in
          </Link>
          .
        </Notice>
      </>
    );
  }
  return (
    <>
      <AuthHeading
        title="Join your team on BizOS"
        description="Set your name and a password to accept the invitation. If you already have a BizOS account, leave both fields empty."
      />
      <ActionForm action={acceptInviteAction} submitLabel="Accept invitation" pendingLabel="Joining..." hidden={{ token }}>
        <FormField name="name" label="Full name" autoComplete="name" maxLength={120} />
        <FormField
          name="password"
          label="Password"
          type="password"
          autoComplete="new-password"
          hint="At least 10 characters. Avoid common passwords."
        />
      </ActionForm>
    </>
  );
}
