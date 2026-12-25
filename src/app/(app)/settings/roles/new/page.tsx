import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { allPermissions, assertPermission } from "@/modules/core";
import { orForbidden } from "../../../../_lib/forbidden";
import { getCtxOrRedirect } from "../../../../_lib/getCtxOrRedirect";
import { createRoleAction } from "../actions";
import { PermissionMatrix } from "../PermissionMatrix";

export const metadata: Metadata = { title: "New role" };

export default async function NewRolePage() {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    assertPermission(ctx, "core.role.manage");
    return (
      <section className="grid max-w-3xl gap-4" aria-labelledby="new-role-heading">
        <div>
          <Link href="/settings/roles" className="text-sm text-primary underline-offset-4 hover:underline">
            Back to roles
          </Link>
          <h2 id="new-role-heading" className="mt-1 text-lg font-medium">
            New role
          </h2>
          <p className="text-sm text-muted-foreground">You can only grant permissions that you hold yourself.</p>
        </div>
        <ActionForm action={createRoleAction} submitLabel="Create role" pendingLabel="Creating...">
          <FormField name="name" label="Role name" required maxLength={60} />
          <PermissionMatrix permissions={[...allPermissions]} granted={{}} />
        </ActionForm>
      </section>
    );
  });
}
