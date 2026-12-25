"use client";

import { useState } from "react";
import { PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "../settings/_components/fields";
import { createDepartmentAction, deleteDepartmentAction, updateDepartmentAction } from "./actions";

export type DepartmentOptions = {
  departments: { id: string; name: string }[];
  heads: { id: string; label: string }[];
  branches: { id: string; name: string }[];
};

type Editing = {
  id: string;
  name: string;
  code: string | null;
  parentId: string | null;
  headEmployeeId: string | null;
  branchId: string | null;
};

const none = (label: string) => ({ value: "", label });

export function DepartmentDialog({ department, options }: { department?: Editing; options: DepartmentOptions }) {
  const [open, setOpen] = useState(false);
  const editing = !!department;
  return (
    <>
      <Button
        variant={editing ? "outline" : "default"}
        size={editing ? "sm" : "default"}
        onClick={() => setOpen(true)}
        aria-label={editing ? `Edit ${department.name}` : undefined}
      >
        {editing ? (
          "Edit"
        ) : (
          <>
            <PlusIcon aria-hidden="true" data-icon="inline-start" />
            New department
          </>
        )}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? "Edit department" : "New department"}</DialogTitle>
            <DialogDescription>
              The head sees their department&apos;s people once the department is saved. A department cannot sit under one of its own sub-departments.
            </DialogDescription>
          </DialogHeader>
          <ActionForm
            action={editing ? updateDepartmentAction : createDepartmentAction}
            submitLabel={editing ? "Save department" : "Create department"}
            pendingLabel="Saving..."
            hidden={editing ? { departmentId: department.id } : undefined}
            onSuccess={() => {
              toast.success(editing ? "Department updated" : "Department created");
              setOpen(false);
            }}
          >
            <FormField name="name" label="Department name" required defaultValue={department?.name} maxLength={100} />
            <FormField name="code" label="Code" defaultValue={department?.code ?? ""} maxLength={20} hint="Optional. Capital letters, digits, - and _." />
            <SelectField
              name="parentId"
              label="Parent department"
              defaultValue={department?.parentId ?? ""}
              options={[none("None (top level)"), ...options.departments.filter((d) => d.id !== department?.id).map((d) => ({ value: d.id, label: d.name }))]}
            />
            <SelectField
              name="headEmployeeId"
              label="Department head"
              defaultValue={department?.headEmployeeId ?? ""}
              options={[none("No head"), ...options.heads.map((h) => ({ value: h.id, label: h.label }))]}
            />
            <SelectField
              name="branchId"
              label="Branch"
              defaultValue={department?.branchId ?? ""}
              options={[none("Any branch"), ...options.branches.map((b) => ({ value: b.id, label: b.name }))]}
            />
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function DeleteDepartmentButton({ id, name }: { id: string; name: string }) {
  return (
    <ConfirmDialog
      trigger={
        <Button variant="destructive" size="sm" aria-label={`Delete ${name}`}>
          Delete
        </Button>
      }
      title={`Delete ${name}?`}
      description="This cannot be undone. A department that still has employees or sub-departments cannot be deleted."
      confirmLabel="Delete department"
      destructive
      onConfirm={() => deleteDepartmentAction(id)}
    />
  );
}
