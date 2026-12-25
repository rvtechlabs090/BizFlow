import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { AuthHeading, Notice } from "@/components/forms/AuthCard";
import { firstParam } from "../../_lib/form";
import { redirectIfAuthenticated } from "../../_lib/landing";
import { safeRedirectTarget } from "../../_lib/safeRedirect";
import { loginAction } from "./actions";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const next = safeRedirectTarget(firstParam(sp.next), "");
  await redirectIfAuthenticated(next || undefined);
  const banner = firstParam(sp.verified)
    ? "Your email is verified. Sign in to continue."
    : firstParam(sp.reset)
      ? "Your password was changed. Sign in with the new password."
      : firstParam(sp.invited)
        ? "Your invitation was accepted. Sign in to continue."
        : null;
  return (
    <>
      <AuthHeading title="Sign in" description="Welcome back to BizOS." />
      {banner && (
        <div className="mb-4">
          <Notice title={banner} tone="success" />
        </div>
      )}
      <ActionForm
        action={loginAction}
        submitLabel="Sign in"
        pendingLabel="Signing in..."
        hidden={next ? { next } : undefined}
        footer={
          <div className="grid gap-2 text-center text-sm text-muted-foreground">
            <Link href="/forgot-password" className="text-primary underline-offset-4 hover:underline">
              Forgot your password?
            </Link>
            <span>
              New to BizOS?{" "}
              <Link href="/register" className="text-primary underline-offset-4 hover:underline">
                Create an account
              </Link>
            </span>
          </div>
        }
      >
        <FormField name="email" label="Email" type="email" autoComplete="username" required />
        <FormField name="password" label="Password" type="password" autoComplete="current-password" required />
      </ActionForm>
    </>
  );
}
