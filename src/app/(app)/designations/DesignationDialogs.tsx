"use client";

import { useState } from "react";
import { PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "../settings/_components/fields";
import { createDesignationAction, deleteDesignationAction, updateDesignationAction } from "./actions";

type Editing = { id: string; title: string; level: number | null; reportsToDesignationId: string | null };

export function DesignationDialog({
  designation,
  options,
}: {
  designation?: Editing;
  options: { id: string; title: string }[];
}) {
  const [open, setOpen] = useState(false);
  const editing = !!designation;
  return (
    <>
      <Button
        variant={editing ? "outline" : "default"}
        size={editing ? "sm" : "default"}
        onClick={() => setOpen(true)}
        aria-label={editing ? `Edit ${designation.title}` : undefined}
      >
        {editing ? (
          "Edit"
        ) : (
          <>
            <PlusIcon aria-hidden="true" data-icon="inline-start" />
            New designation
          </>
        )}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? "Edit designation" : "New designation"}</DialogTitle>
            <DialogDescription>A designation is a job title, such as Accountant or Store Keeper.</DialogDescription>
          </DialogHeader>
          <ActionForm
            action={editing ? updateDesignationAction : createDesignationAction}
            submitLabel={editing ? "Save designation" : "Create designation"}
            pendingLabel="Saving..."
            hidden={editing ? { designationId: designation.id } : undefined}
            onSuccess={() => {
              toast.success(editing ? "Designation updated" : "Designation created");
              setOpen(false);
            }}
          >
            <FormField name="title" label="Title" required defaultValue={designation?.title} maxLength={100} />
            <FormField name="level" label="Level" type="number" defaultValue={designation?.level?.toString() ?? ""} hint="Optional seniority, 0-99." />
            <SelectField
              name="reportsToDesignationId"
              label="Reports to"
              defaultValue={designation?.reportsToDesignationId ?? ""}
              options={[{ value: "", label: "Nobody" }, ...options.filter((o) => o.id !== designation?.id).map((o) => ({ value: o.id, label: o.title }))]}
            />
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function DeleteDesignationButton({ id, title }: { id: string; title: string }) {
  return (
    <ConfirmDialog
      trigger={
        <Button variant="destructive" size="sm" aria-label={`Delete ${title}`}>
          Delete
        </Button>
      }
      title={`Delete ${title}?`}
      description="This cannot be undone. A designation that employees or other designations still use cannot be deleted."
      confirmLabel="Delete designation"
      destructive
      onConfirm={() => deleteDesignationAction(id)}
    />
  );
}
