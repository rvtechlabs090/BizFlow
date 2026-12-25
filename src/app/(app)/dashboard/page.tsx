import type { Metadata } from "next";
import { BuildingIcon, ClockIcon, PackageIcon, UsersIcon } from "lucide-react";
import { EmptyState } from "@/components/feedback/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getDashboardSummary, getShellInfo } from "@/modules/core";
import { getCtxOrRedirect } from "../../_lib/getCtxOrRedirect";

export const metadata: Metadata = { title: "Dashboard" };

const dateTime = new Intl.DateTimeFormat("en-LK", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Colombo",
});
const dateOnly = new Intl.DateTimeFormat("en-LK", { dateStyle: "medium", timeZone: "Asia/Colombo" });

function subscriptionLine(s: { status: string; trialEndsAt: Date | null }): string {
  if (s.status === "trial" && s.trialEndsAt) {
    const days = Math.max(0, Math.ceil((s.trialEndsAt.getTime() - Date.now()) / 86_400_000));
    return `Trial ends ${dateOnly.format(s.trialEndsAt)} (${days} day${days === 1 ? "" : "s"} left)`;
  }
  return `Subscription ${s.status}`;
}

export default async function DashboardPage() {
  const ctx = await getCtxOrRedirect();
  const shell = await getShellInfo(ctx);
  if (!ctx.permissions.has("core.dashboard.read")) {
    return (
      <div className="grid gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Welcome, {shell.userName}</h1>
        <p className="text-sm text-muted-foreground">You do not have access to the dashboard in {shell.tenantName}.</p>
      </div>
    );
  }
  const s = await getDashboardSummary(ctx);
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Welcome, {shell.userName}</h1>
        <p className="text-sm text-muted-foreground">{shell.tenantName}</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription className="flex items-center gap-2">
              <UsersIcon className="size-4" aria-hidden="true" /> Members
            </CardDescription>
            <CardTitle className="text-3xl">{s.memberCount}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription className="flex items-center gap-2">
              <PackageIcon className="size-4" aria-hidden="true" /> Plan
            </CardDescription>
            <CardTitle className="text-3xl">{s.plan?.name ?? "No plan"}</CardTitle>
          </CardHeader>
          {s.subscription && (
            <CardContent className="text-sm text-muted-foreground">{subscriptionLine(s.subscription)}</CardContent>
          )}
        </Card>
        <Card>
          <CardHeader>
            <CardDescription className="flex items-center gap-2">
              <BuildingIcon className="size-4" aria-hidden="true" /> Enabled modules
            </CardDescription>
            <CardTitle className="text-3xl">{s.enabledModules.length}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-1.5">
            {s.enabledModules.map((m) => (
              <Badge key={m.code} variant="secondary">
                {m.name}
              </Badge>
            ))}
          </CardContent>
        </Card>
      </div>

      {s.recentAudit && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ClockIcon className="size-4" aria-hidden="true" /> Recent activity
            </CardTitle>
            <CardDescription>Latest recorded actions in your business (up to 10).</CardDescription>
          </CardHeader>
          <CardContent>
            {s.recentAudit.length === 0 ? (
              <EmptyState title="No activity yet" description="Actions in your business will appear here." />
            ) : (
              <ul className="divide-y text-sm">
                {s.recentAudit.map((e, i) => (
                  <li key={i} className="flex items-center justify-between gap-4 py-2">
                    <span className="min-w-0 truncate">
                      <span className="font-medium">{e.action}</span>
                      <span className="text-muted-foreground"> by {e.actorName ?? "system"}</span>
                    </span>
                    <time dateTime={e.at.toISOString()} className="shrink-0 text-muted-foreground">
                      {dateTime.format(e.at)}
                    </time>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
