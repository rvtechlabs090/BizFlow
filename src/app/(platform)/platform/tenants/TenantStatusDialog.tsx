"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { setTenantStatusAction } from "./actions";

/** Suspend / reactivate with a mandatory reason (written to the platform audit log). */
export function TenantStatusDialog({
  tenantId,
  tenantName,
  target,
}: {
  tenantId: string;
  tenantName: string;
  target: "suspended" | "active";
}) {
  const [open, setOpen] = useState(false);
  const suspend = target === "suspended";
  const verb = suspend ? "Suspend" : "Reactivate";
  return (
    <>
      <Button
        variant={suspend ? "destructive" : "outline"}
        size="sm"
        onClick={() => setOpen(true)}
        aria-label={`${verb} ${tenantName}`}
      >
        {verb}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {verb} {tenantName}?
            </DialogTitle>
            <DialogDescription>
              {suspend
                ? "All of this business's users are blocked on their next request."
                : "This business's users can use the app again on their next request."}{" "}
              A reason is required and is recorded in the audit log.
            </DialogDescription>
          </DialogHeader>
          <ActionForm
            action={setTenantStatusAction}
            submitLabel={verb}
            pendingLabel="Saving..."
            hidden={{ tenantId, status: target }}
            onSuccess={() => {
              toast.success(suspend ? "Tenant suspended" : "Tenant reactivated");
              setOpen(false);
            }}
          >
            <FormField name="reason" label="Reason" required maxLength={500} hint="3 to 500 characters." />
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}
