"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "../../../settings/_components/fields";
import {
  deletePolicyAction,
  seedTemplateAction,
  setLeaveTypeActiveAction,
  updateSettingsAction,
  upsertPolicyAction,
} from "../actions";

export function ActiveToggle({ id, name, active }: { id: string; name: string; active: boolean }) {
  return (
    <ConfirmDialog
      trigger={
        <Button variant="outline" size="sm" aria-label={`${active ? "Deactivate" : "Activate"} ${name}`}>
          {active ? "Deactivate" : "Activate"}
        </Button>
      }
      title={`${active ? "Deactivate" : "Activate"} ${name}?`}
      description={
        active
          ? "Employees will no longer see it on the apply form. Existing requests and balances keep working."
          : "Employees will be able to apply for it again."
      }
      confirmLabel={active ? "Deactivate" : "Activate"}
      destructive={active}
      onConfirm={() => setLeaveTypeActiveAction(id, !active)}
    />
  );
}

export function SeedTemplateButton() {
  return (
    <ConfirmDialog
      trigger={<Button variant="outline">Add Sri Lankan draft template</Button>}
      title="Add the Sri Lankan draft template?"
      description="Draft template: confirm against your policy and the Shop and Office Employees Act. It adds annual, casual, sick and no-pay leave types that do not exist yet; existing types are left alone."
      confirmLabel="Add template"
      onConfirm={() => seedTemplateAction()}
    />
  );
}

const employmentOptions = [
  { value: "", label: "Any employment type" },
  { value: "permanent", label: "Permanent" },
  { value: "contract", label: "Contract" },
  { value: "probation", label: "Probation" },
  { value: "intern", label: "Intern" },
  { value: "casual", label: "Casual" },
];

export function PolicyDialog({ leaveTypeId, leaveTypeName }: { leaveTypeId: string; leaveTypeName: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} aria-label={`Add policy for ${leaveTypeName}`}>
        Add policy
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add policy for {leaveTypeName}</DialogTitle>
            <DialogDescription>
              The policy with the longest-service band that applies wins; a policy for the employee&apos;s own employment type only wins over a general one at the same band. Tenure is measured on 1 January. Saving an existing rule updates its days.
            </DialogDescription>
          </DialogHeader>
          <ActionForm
            action={upsertPolicyAction}
            submitLabel="Save policy"
            pendingLabel="Saving..."
            hidden={{ leaveTypeId }}
            onSuccess={() => {
              toast.success("Policy saved");
              setOpen(false);
            }}
          >
            <SelectField name="employmentType" label="Employment type" options={employmentOptions} defaultValue="" />
            <FormField name="minTenureMonths" label="Minimum tenure (months)" type="number" defaultValue="0" />
            <FormField name="days" label="Days per year" type="number" required />
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function DeletePolicyButton({ id, label }: { id: string; label: string }) {
  return (
    <ConfirmDialog
      trigger={
        <Button variant="destructive" size="sm" aria-label={`Delete policy ${label}`}>
          Delete
        </Button>
      }
      title="Delete this policy?"
      description="Employees matching it fall back to the next matching policy or the leave type's annual days. This cannot be undone."
      confirmLabel="Delete policy"
      destructive
      onConfirm={() => deletePolicyAction(id)}
    />
  );
}

const DAYS = [
  { n: 1, label: "Monday" },
  { n: 2, label: "Tuesday" },
  { n: 3, label: "Wednesday" },
  { n: 4, label: "Thursday" },
  { n: 5, label: "Friday" },
  { n: 6, label: "Saturday" },
  { n: 7, label: "Sunday" },
];

export function WeeklyOffForm({ weeklyOffDays }: { weeklyOffDays: number[] }) {
  return (
    <ActionForm action={updateSettingsAction} submitLabel="Save weekly off days" pendingLabel="Saving..." onSuccess={() => toast.success("Weekly off days saved")}>
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">Weekly off days</legend>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {DAYS.map((d) => (
            <label key={d.n} className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="weeklyOffDays" value={d.n} defaultChecked={weeklyOffDays.includes(d.n)} className="size-4 rounded border-input accent-primary" />
              {d.label}
            </label>
          ))}
        </div>
      </fieldset>
    </ActionForm>
  );
}

