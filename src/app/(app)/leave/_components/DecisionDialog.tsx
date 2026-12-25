"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ActionForm } from "@/components/forms/ActionForm";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { FormStateContext } from "@/components/forms/ActionForm";
import { useContext, useId } from "react";
import { decideLeaveAction } from "../actions";

function NoteField({ required }: { required: boolean }) {
  const state = useContext(FormStateContext);
  const id = useId();
  const error = state && !state.ok ? state.fieldErrors?.note : undefined;
  const echoed = state && !state.ok ? state.values?.note : undefined;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{required ? "Reason for rejecting" : "Note (optional)"}</Label>
      <textarea
        id={id}
        name="note"
        rows={3}
        maxLength={500}
        required={required}
        defaultValue={echoed}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className="w-full rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/30"
      />
      <p id={`${id}-error`} aria-live="polite" className="text-xs text-destructive">
        {error}
      </p>
    </div>
  );
}

/** Approve or reject one request. Rejecting needs a note of at least 3 characters (checked again on the server). */
export function DecisionDialog({
  requestId,
  decision,
  applicant,
  summary,
}: {
  requestId: string;
  decision: "approve" | "reject";
  applicant: string;
  summary: string;
}) {
  const [open, setOpen] = useState(false);
  const approve = decision === "approve";
  return (
    <>
      <Button variant={approve ? "default" : "outline"} size="sm" onClick={() => setOpen(true)} aria-label={`${approve ? "Approve" : "Reject"} leave for ${applicant}, ${summary}`}>
        {approve ? "Approve" : "Reject"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{approve ? "Approve" : "Reject"} leave for {applicant}?</DialogTitle>
            <DialogDescription>{summary}</DialogDescription>
          </DialogHeader>
          <ActionForm
            action={decideLeaveAction}
            submitLabel={approve ? "Approve request" : "Reject request"}
            pendingLabel="Saving..."
            hidden={{ requestId, decision }}
            onSuccess={() => {
              toast.success(approve ? "Request approved" : "Request rejected");
              setOpen(false);
            }}
          >
            <NoteField required={!approve} />
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}
