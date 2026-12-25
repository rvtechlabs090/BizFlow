"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { adjustBalanceAction } from "../actions";

export function AdjustDialog({
  employeeId,
  employeeName,
  leaveTypeId,
  leaveTypeName,
  year,
}: {
  employeeId: string;
  employeeName: string;
  leaveTypeId: string;
  leaveTypeName: string;
  year: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} aria-label={`Adjust ${leaveTypeName} balance for ${employeeName}`}>
        Adjust
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Adjust {leaveTypeName} for {employeeName}
            </DialogTitle>
            <DialogDescription>
              Adds to (or, with a minus sign, removes from) the {year} balance, in steps of 0.5 days. A note is required and the change is recorded in the audit log.
            </DialogDescription>
          </DialogHeader>
          <ActionForm
            action={adjustBalanceAction}
            submitLabel="Save adjustment"
            pendingLabel="Saving..."
            hidden={{ employeeId, leaveTypeId, year: String(year) }}
            onSuccess={() => {
              toast.success("Balance adjusted");
              setOpen(false);
            }}
          >
            <FormField name="delta" label="Days to add (negative to remove)" type="number" required hint="For example 2 or -0.5." />
            <FormField name="note" label="Note" required maxLength={500} />
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}
