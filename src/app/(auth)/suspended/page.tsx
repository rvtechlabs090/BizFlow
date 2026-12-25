import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthHeading, Notice } from "@/components/forms/AuthCard";
import { Button } from "@/components/ui/button";
import { getAppDb, getSessionInfo } from "@/modules/core";
import { logoutAction, switchWorkspaceFormAction } from "../../_actions/session";
import { redirectUnlessSuspended } from "../../_lib/landing";
import { getSessionToken } from "../../_lib/session";

export const metadata: Metadata = { title: "Workspace unavailable" };

export default async function SuspendedPage() {
  await redirectUnlessSuspended();
  const info = await getSessionInfo(getAppDb(), await getSessionToken());
  if (!info) redirect("/login");
  const others = info.workspaces.filter((w) => w.tenantId !== info.activeTenantId);
  return (
    <>
      <AuthHeading title="Workspace unavailable" />
      <Notice title="This workspace is suspended or its subscription is not active." tone="error">
        Contact your business owner or BizOS support to restore access.
      </Notice>
      {others.length > 0 && (
        <div className="mt-6 grid gap-2">
          <p className="text-sm text-muted-foreground">Switch to another workspace</p>
          {others.map((w) => (
            <form key={w.tenantId} action={switchWorkspaceFormAction}>
              <input type="hidden" name="tenantId" value={w.tenantId} />
              <Button type="submit" variant="outline" size="lg" className="w-full justify-start">
                {w.tenantName}
              </Button>
            </form>
          ))}
        </div>
      )}
      <form action={logoutAction} className="mt-6 text-center">
        <Button type="submit" variant="link" size="sm">
          Sign out
        </Button>
      </form>
    </>
  );
}
