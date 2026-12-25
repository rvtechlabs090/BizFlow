import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthHeading } from "@/components/forms/AuthCard";
import { Button } from "@/components/ui/button";
import { getAppDb, getSessionInfo } from "@/modules/core";
import { logoutAction, switchWorkspaceFormAction } from "../../_actions/session";
import { firstParam } from "../../_lib/form";
import { safeReturnPath } from "../../_lib/loginRedirect";
import { getSessionToken } from "../../_lib/session";

export const metadata: Metadata = { title: "Choose a workspace" };

export default async function SelectWorkspacePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const next = safeReturnPath(firstParam((await searchParams).next));
  const info = await getSessionInfo(getAppDb(), await getSessionToken());
  if (!info) redirect("/login");
  if (info.workspaces.length === 0) redirect("/onboarding");
  return (
    <>
      <AuthHeading title="Choose a workspace" description="You belong to more than one business." />
      <ul className="grid gap-2">
        {info.workspaces.map((w) => (
          <li key={w.tenantId}>
            <form action={switchWorkspaceFormAction}>
              <input type="hidden" name="tenantId" value={w.tenantId} />
              {next && <input type="hidden" name="next" value={next} />}
              <Button type="submit" variant="outline" size="lg" className="w-full justify-start">
                {w.tenantName}
              </Button>
            </form>
          </li>
        ))}
      </ul>
      <form action={logoutAction} className="mt-6 text-center">
        <Button type="submit" variant="link" size="sm">
          Sign out
        </Button>
      </form>
    </>
  );
}
