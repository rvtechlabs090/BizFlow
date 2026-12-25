"use client";

import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { cancelLeaveAction } from "../actions";

export function CancelButton({ requestId, label, approved }: { requestId: string; label: string; approved: boolean }) {
  return (
    <ConfirmDialog
      trigger={
        <Button variant="outline" size="sm" aria-label={`Cancel leave ${label}`}>
          Cancel
        </Button>
      }
      title="Cancel this leave request?"
      description={
        approved
          ? "The days are returned to the balance. Approved leave that has already started can only be cancelled by HR."
          : "The request is withdrawn and the reserved days are released."
      }
      confirmLabel="Cancel request"
      cancelLabel="Keep request"
      destructive
      onConfirm={() => cancelLeaveAction(requestId)}
    />
  );
}
