import type { Metadata } from "next";
import Link from "next/link";
import { LockIcon, PlusIcon } from "lucide-react";
import { EmptyState } from "@/components/feedback/EmptyState";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { assertPermission, listRoles } from "@/modules/core";
import { orForbidden } from "../../../_lib/forbidden";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";

export const metadata: Metadata = { title: "Roles" };

export default async function RolesPage() {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    assertPermission(ctx, "core.role.manage");
    const roles = await listRoles(ctx);
    return (
      <section className="grid gap-4" aria-labelledby="roles-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="roles-heading" className="text-lg font-medium">
            Roles
          </h2>
          <Link href="/settings/roles/new" className={cn(buttonVariants())}>
            <PlusIcon aria-hidden="true" data-icon="inline-start" />
            New role
          </Link>
        </div>
        {roles.length === 0 ? (
          <EmptyState title="No roles yet" />
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {roles.map((r) => {
              const owner = r.key === "owner" && r.isSystem;
              return (
                <li key={r.id}>
                  <Link
                    href={`/settings/roles/${r.id}`}
                    className="block rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    <Card className="h-full transition-colors hover:bg-muted/50">
                      <CardHeader>
                        <CardTitle className="flex items-center gap-2">
                          {r.name}
                          {owner && (
                            <Badge variant="secondary">
                              <LockIcon aria-hidden="true" /> Read-only
                            </Badge>
                          )}
                        </CardTitle>
                        <CardDescription>
                          {r.description ?? "Custom role"} · {r.permissions.length} permission
                          {r.permissions.length === 1 ? "" : "s"}
                        </CardDescription>
                      </CardHeader>
                    </Card>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    );
  });
}
