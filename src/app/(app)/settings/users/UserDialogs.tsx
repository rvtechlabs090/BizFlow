"use client";

import { useState } from "react";
import { UserPlusIcon } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RoleCheckboxes } from "../_components/fields";
import { disableMemberAction, inviteAction, setRolesAction } from "./actions";

type RoleOption = { id: string; name: string; description?: string | null };

export function InviteDialog({ roles }: { roles: RoleOption[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <UserPlusIcon aria-hidden="true" data-icon="inline-start" />
        Invite user
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Invite a user</DialogTitle>
            <DialogDescription>We will email them a link to join your business. It is valid for 7 days.</DialogDescription>
          </DialogHeader>
          <ActionForm
            action={inviteAction}
            submitLabel="Send invitation"
            pendingLabel="Sending..."
            onSuccess={() => {
              toast.success("Invitation sent");
              setOpen(false);
            }}
          >
            <FormField name="email" label="Email" type="email" autoComplete="off" required />
            <RoleCheckboxes roles={roles} />
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function MemberActions({
  membershipId,
  name,
  status,
  roles,
  selectedRoleIds,
  canManage,
  isSelf,
  hideRoleEdit = false,
}: {
  membershipId: string;
  name: string;
  status: string;
  roles: RoleOption[];
  selectedRoleIds: string[];
  canManage: boolean;
  isSelf: boolean;
  /** UI hint only (own row, or an Owner row viewed by a non-Owner); core stays authoritative. */
  hideRoleEdit?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (!canManage) return null;
  return (
    <div className="flex justify-end gap-2">
      {!hideRoleEdit && (
        <Button variant="outline" size="sm" onClick={() => setOpen(true)} aria-label={`Edit roles for ${name}`}>
          Edit roles
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit roles</DialogTitle>
            <DialogDescription>Choose the roles {name} should have.</DialogDescription>
          </DialogHeader>
          <ActionForm
            action={setRolesAction}
            submitLabel="Save roles"
            pendingLabel="Saving..."
            hidden={{ membershipId }}
            onSuccess={() => {
              toast.success("Roles updated");
              setOpen(false);
            }}
          >
            <RoleCheckboxes roles={roles} selected={selectedRoleIds} />
          </ActionForm>
        </DialogContent>
      </Dialog>
      {status === "active" && !isSelf && (
        <ConfirmDialog
          trigger={
            <Button variant="destructive" size="sm" aria-label={`Disable ${name}`}>
              Disable
            </Button>
          }
          title={`Disable ${name}?`}
          description="They will be signed out on their next request and can no longer use this business. You can invite them again later."
          confirmLabel="Disable member"
          destructive
          onConfirm={() => disableMemberAction(membershipId)}
        />
      )}
    </div>
  );
}
