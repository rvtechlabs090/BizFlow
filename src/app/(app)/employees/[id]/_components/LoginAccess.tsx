"use client";

import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RoleCheckboxes } from "../../../settings/_components/fields";
import { inviteEmployeeLoginAction, linkEmployeeLoginAction, unlinkEmployeeLoginAction } from "../../actions";
import { humanize } from "../../_components/helpers";

export type LoginAccessProps = {
  employeeId: string;
  exited: boolean;
  linked: { membershipId: string; email: string | null; status: string } | null;
  /** null when the viewer may not list logins */
  linkable: { membershipId: string; email: string; name: string }[] | null;
  /** null when the viewer may not invite */
  roles: { id: string; name: string; description?: string | null }[] | null;
  /** needs core.user.manage */
  canUnlink: boolean;
  /** needs core.user.manage and hrm.employee.sensitive.read */
  canLink: boolean;
};

export function LoginAccess({ employeeId, exited, linked, linkable, roles, canUnlink, canLink }: LoginAccessProps) {
  if (linked) {
    return (
      <div className="grid gap-3">
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span>{linked.email ? "Linked login:" : "A login is linked to this employee."}</span>
          {linked.email && <strong>{linked.email}</strong>}
          <Badge variant={linked.status === "active" ? "default" : "outline"}>{humanize(linked.status)}</Badge>
        </p>
        <p className="text-sm text-muted-foreground">
          This person sees their own record when they sign in. Unlinking does not disable the login; manage that under Users.
        </p>
        {canUnlink && (
          <div>
            <ConfirmDialog
              trigger={<Button variant="outline">Unlink login</Button>}
              title="Unlink this login?"
              description={`${linked.email ?? "This login"} will no longer be connected to this employee record and will lose self-service access to it.`}
              confirmLabel="Unlink"
              destructive
              onConfirm={() => unlinkEmployeeLoginAction(employeeId)}
            />
          </div>
        )}
      </div>
    );
  }
  if (exited) {
    return <p className="text-sm text-muted-foreground">This employee has left and has no linked login.</p>;
  }
  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">No login is linked to this employee.</p>
      {canLink && linkable && (
        <details className="rounded-xl border p-4">
          <summary className="cursor-pointer text-sm font-medium">Link an existing login</summary>
          {linkable.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">Every active login is already linked to an employee.</p>
          ) : (
            <ActionForm
              action={linkEmployeeLoginAction}
              submitLabel="Link login"
              pendingLabel="Linking..."
              hidden={{ employeeId }}
              className="mt-4 max-w-md"
            >
              <div className="grid gap-1">
                <label htmlFor="link-membership" className="text-sm font-medium">
                  Login
                </label>
                <select id="link-membership" name="membershipId" required defaultValue="" className="h-9 rounded-lg border bg-background px-2 text-sm">
                  <option value="" disabled>
                    Choose a login
                  </option>
                  {linkable.map((l) => (
                    <option key={l.membershipId} value={l.membershipId}>
                      {l.name} ({l.email})
                    </option>
                  ))}
                </select>
              </div>
            </ActionForm>
          )}
        </details>
      )}
      {canLink && roles && (
        <details className="rounded-xl border p-4">
          <summary className="cursor-pointer text-sm font-medium">Invite by email</summary>
          <ActionForm
            action={inviteEmployeeLoginAction}
            submitLabel="Send invitation"
            pendingLabel="Sending..."
            hidden={{ employeeId }}
            className="mt-4 max-w-md"
          >
            <FormField name="email" label="Email" type="email" autoComplete="off" required maxLength={254} />
            <RoleCheckboxes roles={roles} />
          </ActionForm>
        </details>
      )}
    </div>
  );
}
