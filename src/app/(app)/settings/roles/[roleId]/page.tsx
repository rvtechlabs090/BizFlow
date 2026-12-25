import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LockIcon } from "lucide-react";
import { ActionForm } from "@/components/forms/ActionForm";
import { allPermissions, assertPermission, listRoles } from "@/modules/core";
import { orForbidden } from "../../../../_lib/forbidden";
import { getCtxOrRedirect } from "../../../../_lib/getCtxOrRedirect";
import { updateRoleAction } from "../actions";
import { PermissionMatrix } from "../PermissionMatrix";

export const metadata: Metadata = { title: "Edit role" };

export default async function EditRolePage({ params }: { params: Promise<{ roleId: string }> }) {
  const ctx = await getCtxOrRedirect();
  const { roleId } = await params;
  return orForbidden(async () => {
    assertPermission(ctx, "core.role.manage");
    const role = (await listRoles(ctx)).find((r) => r.id === roleId);
    if (!role) notFound();
    const owner = role.key === "owner" && role.isSystem;
    const granted = Object.fromEntries(role.permissions.map((g) => [g.code, g.scope]));
    return (
      <section className="grid max-w-3xl gap-4" aria-labelledby="edit-role-heading">
        <div>
          <Link href="/settings/roles" className="text-sm text-primary underline-offset-4 hover:underline">
            Back to roles
          </Link>
          <h2 id="edit-role-heading" className="mt-1 text-lg font-medium">
            {role.name}
          </h2>
          {role.description && <p className="text-sm text-muted-foreground">{role.description}</p>}
        </div>
        {owner ? (
          <>
            <p className="flex items-center gap-2 rounded-lg border bg-muted/50 px-3 py-2 text-sm">
              <LockIcon className="size-4" aria-hidden="true" />
              The Owner role always has every permission and cannot be changed.
            </p>
            <PermissionMatrix permissions={[...allPermissions]} granted={granted} readOnly />
          </>
        ) : (
          <ActionForm action={updateRoleAction} submitLabel="Save permissions" pendingLabel="Saving..." hidden={{ roleId: role.id }}>
            <PermissionMatrix permissions={[...allPermissions]} granted={granted} />
          </ActionForm>
        )}
      </section>
    );
  });
}
