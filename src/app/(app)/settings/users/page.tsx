import type { Metadata } from "next";
import { Badge } from "@/components/ui/badge";
import { DataTable } from "@/components/data-table/DataTable";
import { formatDate } from "@/lib/format";
import { listMembers, listRoles, type RoleView } from "@/modules/core";
import { firstParam } from "../../../_lib/form";
import { orForbidden } from "../../../_lib/forbidden";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";
import { InviteDialog, MemberActions } from "./UserDialogs";

export const metadata: Metadata = { title: "Users" };

const PAGE_SIZE = 20;

export default async function UsersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await getCtxOrRedirect();
  const sp = await searchParams;
  return orForbidden(async () => {
    const page = Math.max(1, Math.trunc(Number(firstParam(sp.page))) || 1);
    const q = (firstParam(sp.q) ?? "").slice(0, 200);
    const { rows, total } = await listMembers(ctx, { page, pageSize: PAGE_SIZE, search: q });
    const canInvite = ctx.permissions.has("core.user.invite");
    const canManage = ctx.permissions.has("core.user.manage");
    let roles: RoleView[] = [];
    if (canInvite || canManage) roles = await listRoles(ctx);
    const roleOptions = roles.map((r) => ({ id: r.id, name: r.name, description: r.description }));
    const ownerRoleId = roles.find((r) => r.key === "owner" && r.isSystem)?.id;
    const holdsOwner = (m: { roles: { id: string }[] }) => !!ownerRoleId && m.roles.some((r) => r.id === ownerRoleId);
    // Fails closed (button hidden) if the viewer's own row is not on this page.
    const viewerIsOwner = rows.some((m) => m.membershipId === ctx.membershipId && holdsOwner(m));
    return (
      <section className="grid gap-4" aria-labelledby="users-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="users-heading" className="text-lg font-medium">
            Users
          </h2>
          {canInvite && <InviteDialog roles={roleOptions} />}
        </div>
        <DataTable
          caption="Members"
          columns={[
            { key: "name", header: "Name" },
            { key: "email", header: "Email" },
            { key: "roles", header: "Roles" },
            { key: "status", header: "Status" },
            { key: "joined", header: "Joined" },
            ...(canManage ? [{ key: "actions", header: <span className="sr-only">Actions</span>, className: "text-right" }] : []),
          ]}
          rows={rows.map((m) => ({
            id: m.membershipId,
            cells: {
              name: <span className="font-medium">{m.name}</span>,
              email: m.email,
              roles: (
                <div className="flex flex-wrap gap-1">
                  {m.roles.map((r) => (
                    <Badge key={r.id} variant="secondary">
                      {r.name}
                    </Badge>
                  ))}
                </div>
              ),
              status: <Badge variant={m.status === "active" ? "default" : "outline"}>{m.status}</Badge>,
              joined: formatDate(m.createdAt),
              actions: (
                <MemberActions
                  membershipId={m.membershipId}
                  name={m.name}
                  status={m.status}
                  roles={roleOptions}
                  selectedRoleIds={m.roles.map((r) => r.id)}
                  canManage={canManage}
                  isSelf={m.membershipId === ctx.membershipId}
                  hideRoleEdit={m.membershipId === ctx.membershipId || (holdsOwner(m) && !viewerIsOwner)}
                />
              ),
            },
          }))}
          total={total}
          page={page}
          pageSize={PAGE_SIZE}
          query={q}
          searchPlaceholder="Search name or email"
          emptyTitle="No members yet"
        />
      </section>
    );
  });
}
