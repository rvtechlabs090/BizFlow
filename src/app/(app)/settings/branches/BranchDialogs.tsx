"use client";

import { useState } from "react";
import { PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CheckboxField } from "../_components/fields";
import { createBranchAction, updateBranchAction } from "./actions";

export function BranchDialog({
  branch,
}: {
  /** omit to create a new branch */
  branch?: { id: string; name: string; address: string | null; isHeadOffice: boolean };
}) {
  const [open, setOpen] = useState(false);
  const editing = !!branch;
  return (
    <>
      <Button variant={editing ? "outline" : "default"} size={editing ? "sm" : "default"} onClick={() => setOpen(true)} aria-label={editing ? `Edit ${branch.name}` : undefined}>
        {editing ? (
          "Edit"
        ) : (
          <>
            <PlusIcon aria-hidden="true" data-icon="inline-start" />
            New branch
          </>
        )}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? "Edit branch" : "New branch"}</DialogTitle>
            <DialogDescription>Making a branch the head office removes that mark from the current one.</DialogDescription>
          </DialogHeader>
          <ActionForm
            action={editing ? updateBranchAction : createBranchAction}
            submitLabel={editing ? "Save branch" : "Create branch"}
            pendingLabel="Saving..."
            hidden={editing ? { branchId: branch.id } : undefined}
            onSuccess={() => {
              toast.success(editing ? "Branch updated" : "Branch created");
              setOpen(false);
            }}
          >
            <FormField name="name" label="Branch name" required defaultValue={branch?.name} maxLength={120} />
            <FormField name="address" label="Address" defaultValue={branch?.address ?? ""} maxLength={500} />
            <CheckboxField name="isHeadOffice" label="Head office" defaultChecked={branch?.isHeadOffice} />
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}
