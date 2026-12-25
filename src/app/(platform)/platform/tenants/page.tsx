import type { Metadata } from "next";
import { DataTable } from "@/components/data-table/DataTable";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { getAppDb } from "@/modules/core";
import { listTenants } from "@/modules/platform";
import { firstParam } from "../../../_lib/form";
import { getPlatformActorOrRedirect } from "../../../_lib/platformSession";
import { platformLogoutAction } from "./actions";
import { TenantStatusDialog } from "./TenantStatusDialog";

export const metadata: Metadata = { title: "Tenants | Platform" };

const PAGE_SIZE = 25;

export default async function PlatformTenantsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const actor = await getPlatformActorOrRedirect();
  const sp = await searchParams;
  const page = Math.max(1, Math.trunc(Number(firstParam(sp.page))) || 1);
  const { rows, total } = await listTenants(getAppDb(), actor, { page, pageSize: PAGE_SIZE });
  const canChange = actor.platformRole === "super_admin" || actor.platformRole === "admin";
  return (
    <section className="grid gap-4" aria-labelledby="tenants-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 id="tenants-heading" className="text-2xl font-semibold tracking-tight">
            Tenants
          </h1>
          <p className="text-sm text-muted-foreground">
            Metadata only. Signed in as <Badge variant="secondary">{actor.platformRole}</Badge>
            {!canChange && " (read-only)"}
          </p>
        </div>
        <form action={platformLogoutAction}>
          <Button type="submit" variant="outline">
            Sign out
          </Button>
        </form>
      </div>
      <DataTable
        caption="Tenants"
        searchable={false}
        columns={[
          { key: "name", header: "Business" },
          { key: "slug", header: "Slug" },
          { key: "status", header: "Status" },
          { key: "plan", header: "Plan" },
          { key: "members", header: "Members" },
          { key: "created", header: "Created" },
          ...(canChange ? [{ key: "actions", header: <span className="sr-only">Actions</span>, className: "text-right" }] : []),
        ]}
        rows={rows.map((t) => ({
          id: t.id,
          cells: {
            name: <span className="font-medium">{t.name}</span>,
            slug: t.slug ?? "none",
            status: <Badge variant={t.status === "active" ? "default" : "destructive"}>{t.status}</Badge>,
            plan: t.planCode ?? "none",
            members: String(t.memberCount),
            created: formatDate(t.createdAt),
            actions:
              canChange && (t.status === "active" || t.status === "suspended") ? (
                <div className="flex justify-end">
                  <TenantStatusDialog
                    tenantId={t.id}
                    tenantName={t.name}
                    target={t.status === "active" ? "suspended" : "active"}
                  />
                </div>
              ) : null,
          },
        }))}
        total={total}
        page={page}
        pageSize={PAGE_SIZE}
        emptyTitle="No tenants yet"
      />
    </section>
  );
}
