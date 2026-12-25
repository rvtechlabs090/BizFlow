"use client";

import { useState } from "react";
import { PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "../settings/_components/fields";
import { HOLIDAY_TYPE_OPTIONS } from "./holidayTypes";
import { createHolidayAction, deleteHolidayAction, seedTemplateAction, updateHolidayAction } from "./actions";

type Editing = { id: string; date: string; name: string; type: string };

export function HolidayDialog({ holiday, defaultYear }: { holiday?: Editing; defaultYear: number }) {
  const [open, setOpen] = useState(false);
  const editing = !!holiday;
  return (
    <>
      <Button
        variant={editing ? "outline" : "default"}
        size={editing ? "sm" : "default"}
        onClick={() => setOpen(true)}
        aria-label={editing ? `Edit ${holiday.name}` : undefined}
      >
        {editing ? (
          "Edit"
        ) : (
          <>
            <PlusIcon aria-hidden="true" data-icon="inline-start" />
            Add holiday
          </>
        )}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? "Edit holiday" : "Add holiday"}</DialogTitle>
            <DialogDescription>
              Holidays apply to every employee. Leave that is already approved keeps its days if you change a holiday later.
            </DialogDescription>
          </DialogHeader>
          <ActionForm
            action={editing ? updateHolidayAction : createHolidayAction}
            submitLabel={editing ? "Save holiday" : "Add holiday"}
            pendingLabel="Saving..."
            hidden={editing ? { holidayId: holiday.id } : undefined}
            onSuccess={() => {
              toast.success(editing ? "Holiday updated" : "Holiday added");
              setOpen(false);
            }}
          >
            <FormField name="date" label="Date" type="date" required defaultValue={holiday?.date ?? `${defaultYear}-01-01`} />
            <FormField name="name" label="Name" required defaultValue={holiday?.name} maxLength={100} />
            <SelectField name="type" label="Type" defaultValue={holiday?.type ?? "public"} options={HOLIDAY_TYPE_OPTIONS} />
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function DeleteHolidayButton({ id, name }: { id: string; name: string }) {
  return (
    <ConfirmDialog
      trigger={
        <Button variant="destructive" size="sm" aria-label={`Delete ${name}`}>
          Delete
        </Button>
      }
      title={`Delete ${name}?`}
      description="This cannot be undone. Leave that is already approved keeps its day count."
      confirmLabel="Delete holiday"
      destructive
      onConfirm={() => deleteHolidayAction(id)}
    />
  );
}

export function SeedTemplateButton({ year }: { year: number }) {
  return (
    <ConfirmDialog
      trigger={<Button variant="outline">Add fixed-date holidays for {year}</Button>}
      title={`Add fixed-date holidays for ${year}?`}
      description="Adds Independence Day (4 February), May Day (1 May) and Christmas Day (25 December) if they are missing. This is an unverified draft list. Poya days, Vesak, Eid, Deepavali and other holidays change every year and must be added by hand."
      confirmLabel="Add holidays"
      onConfirm={async () => {
        const r = await seedTemplateAction(year);
        if (r.ok) toast.success(r.data?.created ? `Added ${r.data.created} holidays` : "Nothing to add, they already exist");
        return r;
      }}
    />
  );
}
