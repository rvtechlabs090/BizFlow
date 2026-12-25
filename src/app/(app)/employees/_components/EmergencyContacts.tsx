"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { addEmergencyContactAction, removeEmergencyContactAction } from "../actions";

export type ContactRow = { id: string; name: string; relationship: string; phone: string };

export function EmergencyContacts({
  employeeId,
  contacts,
  canEdit,
}: {
  employeeId: string;
  contacts: ContactRow[];
  canEdit: boolean;
}) {
  const [formKey, setFormKey] = useState(0);
  return (
    <div className="grid gap-4">
      {contacts.length === 0 ? (
        <p className="text-sm text-muted-foreground">No emergency contacts yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <Table>
            <caption className="sr-only">Emergency contacts</caption>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Relationship</TableHead>
                <TableHead>Phone</TableHead>
                {canEdit && (
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {contacts.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-medium">{c.name}</TableCell>
                  <TableCell>{c.relationship}</TableCell>
                  <TableCell>{c.phone}</TableCell>
                  {canEdit && (
                    <TableCell className="text-right">
                      <ConfirmDialog
                        trigger={
                          <Button variant="destructive" size="sm" aria-label={`Remove ${c.name}`}>
                            Remove
                          </Button>
                        }
                        title={`Remove ${c.name}?`}
                        description="This emergency contact will be deleted."
                        confirmLabel="Remove contact"
                        destructive
                        onConfirm={() => removeEmergencyContactAction(employeeId, c.id)}
                      />
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {canEdit && (
        <details className="rounded-xl border p-4">
          <summary className="cursor-pointer text-sm font-medium">Add emergency contact</summary>
          <ActionForm
            key={formKey}
            onSuccess={() => setFormKey((k) => k + 1)}
            action={addEmergencyContactAction}
            submitLabel="Add contact"
            pendingLabel="Adding..."
            hidden={{ employeeId }}
            className="mt-4 max-w-md"
          >
            <FormField name="name" label="Name" required maxLength={80} />
            <FormField name="relationship" label="Relationship" required maxLength={60} />
            <FormField name="phone" label="Phone" type="tel" required maxLength={20} />
          </ActionForm>
        </details>
      )}
    </div>
  );
}
