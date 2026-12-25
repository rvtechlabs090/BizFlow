"use client";

import { useState } from "react";
import { PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CheckboxField, SelectField } from "../../../settings/_components/fields";
import { createLeaveTypeAction, updateLeaveTypeAction } from "../actions";

export type EditingType = {
  id: string;
  name: string;
  code: string;
  paid: boolean;
  accrualMethod: string;
  annualDays: number;
  carryForwardMax: number;
  requiresDocumentAfterDays: number | null;
  halfDayAllowed: boolean;
  allowNegative: boolean;
  sortOrder: number;
};

export function LeaveTypeDialog({ leaveType }: { leaveType?: EditingType }) {
  const [open, setOpen] = useState(false);
  const editing = !!leaveType;
  return (
    <>
      <Button
        variant={editing ? "outline" : "default"}
        size={editing ? "sm" : "default"}
        onClick={() => setOpen(true)}
        aria-label={editing ? `Edit ${leaveType.name}` : undefined}
      >
        {editing ? (
          "Edit"
        ) : (
          <>
            <PlusIcon aria-hidden="true" data-icon="inline-start" />
            New leave type
          </>
        )}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit leave type" : "New leave type"}</DialogTitle>
            <DialogDescription>
              Days are in steps of 0.5. The code cannot be changed after the type is created.
            </DialogDescription>
          </DialogHeader>
          <ActionForm
            action={editing ? updateLeaveTypeAction : createLeaveTypeAction}
            submitLabel={editing ? "Save leave type" : "Create leave type"}
            pendingLabel="Saving..."
            hidden={editing ? { leaveTypeId: leaveType.id } : undefined}
            onSuccess={() => {
              toast.success(editing ? "Leave type updated" : "Leave type created");
              setOpen(false);
            }}
          >
            <FormField name="name" label="Name" required defaultValue={leaveType?.name} maxLength={60} />
            {editing ? (
              <p className="text-sm">
                <span className="font-medium">Code:</span> {leaveType.code}
              </p>
            ) : (
              <FormField name="code" label="Code" required maxLength={20} hint="Letters, digits and _. Stored in capitals." />
            )}
            <CheckboxField name="paid" label="Paid leave" defaultChecked={leaveType?.paid ?? true} />
            <SelectField
              name="accrualMethod"
              label="Entitlement for part years"
              defaultValue={leaveType?.accrualMethod ?? "annual"}
              options={[
                { value: "annual", label: "Full entitlement for the year" },
                { value: "prorated", label: "Pro-rated for people who join mid-year" },
              ]}
            />
            <FormField name="annualDays" label="Annual days" type="number" required defaultValue={String(leaveType?.annualDays ?? 0)} hint="Default entitlement when no policy matches." />
            <FormField name="carryForwardMax" label="Carry forward at most (days)" type="number" defaultValue={String(leaveType?.carryForwardMax ?? 0)} />
            <FormField
              name="requiresDocumentAfterDays"
              label="Document needed after (days)"
              type="number"
              defaultValue={leaveType?.requiresDocumentAfterDays?.toString() ?? ""}
              hint="For example a medical certificate for more than 2 days. Shown to staff but not enforced yet."
            />
            <CheckboxField name="halfDayAllowed" label="Allow half days" defaultChecked={leaveType?.halfDayAllowed ?? false} />
            <CheckboxField name="allowNegative" label="Allow a negative balance" hint="Used for unpaid leave." defaultChecked={leaveType?.allowNegative ?? false} />
            <FormField name="sortOrder" label="Display order" type="number" defaultValue={String(leaveType?.sortOrder ?? 0)} />
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}
