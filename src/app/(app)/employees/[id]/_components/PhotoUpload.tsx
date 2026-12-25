"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { Button } from "@/components/ui/button";
import { removeEmployeePhotoAction, setEmployeePhotoAction } from "../../actions";

export function PhotoUpload({ employeeId, hasPhoto }: { employeeId: string; hasPhoto: boolean }) {
  const [formKey, setFormKey] = useState(0);
  return (
    <div className="grid gap-3">
      <ActionForm
        key={formKey}
        onSuccess={() => setFormKey((k) => k + 1)}
        action={setEmployeePhotoAction}
        submitLabel={hasPhoto ? "Replace photo" : "Upload photo"}
        pendingLabel="Uploading..."
        hidden={{ employeeId }}
        className="max-w-md"
      >
        <FormField name="file" label="Photo" type="file" required hint="PNG, JPEG or WebP, up to 2 MB." />
      </ActionForm>
      {hasPhoto && (
        <div>
          <ConfirmDialog
            trigger={
              <Button variant="destructive" size="sm">
                Remove photo
              </Button>
            }
            title="Remove photo?"
            description="The photo will be deleted."
            confirmLabel="Remove photo"
            destructive
            onConfirm={() => removeEmployeePhotoAction(employeeId)}
          />
        </div>
      )}
    </div>
  );
}
