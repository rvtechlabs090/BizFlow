import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm } from "@/components/forms/ActionForm";
import { AuthHeading, Notice } from "@/components/forms/AuthCard";
import { firstParam } from "../../_lib/form";
import { verifyAction } from "./actions";

export const metadata: Metadata = { title: "Verify your email" };

export default async function VerifyPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = firstParam((await searchParams).token);
  if (!token) {
    return (
      <>
        <AuthHeading title="Verify your email" />
        <Notice title="This verification link is invalid or has expired." tone="error">
          <Link href="/register" className="text-primary underline-offset-4 hover:underline">
            Create an account
          </Link>{" "}
          or{" "}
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
      <AuthHeading title="Verify your email" description="Confirm your email address to activate your account." />
      <ActionForm action={verifyAction} submitLabel="Confirm email" pendingLabel="Verifying..." hidden={{ token }} />
    </>
  );
}
