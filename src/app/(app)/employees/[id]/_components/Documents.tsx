"use client";

import { useId, useState } from "react";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { deleteDocumentAction, uploadDocumentAction } from "../../actions";

export type DocumentRowView = {
  id: string;
  type: string;
  title: string;
  fileName: string;
  size: number;
  visibleToEmployee: boolean;
  createdAt: string;
};

const TYPES: [string, string][] = [
  ["nic_copy", "NIC copy"],
  ["contract", "Contract"],
  ["certificate", "Certificate"],
  ["cv", "CV"],
  ["other", "Other"],
];
const typeLabel = (v: string) => TYPES.find(([k]) => k === v)?.[1] ?? v;
const formatSize = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function Documents({
  employeeId,
  documents,
  canManage,
}: {
  employeeId: string;
  documents: DocumentRowView[];
  canManage: boolean;
}) {
  const [formKey, setFormKey] = useState(0);
  const typeId = useId();
  return (
    <div className="grid gap-4">
      {documents.length === 0 ? (
        <p className="text-sm text-muted-foreground">No documents yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <Table>
            <caption className="sr-only">Employee documents</caption>
            <TableHeader>
              <TableRow>
                <TableHead>Title</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>File</TableHead>
                <TableHead>Visible to employee</TableHead>
                <TableHead>Uploaded</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {documents.map((d) => (
                <TableRow key={d.id}>
                  <TableCell className="font-medium">{d.title}</TableCell>
                  <TableCell>{typeLabel(d.type)}</TableCell>
                  <TableCell>
                    {d.fileName} ({formatSize(d.size)})
                  </TableCell>
                  <TableCell>{d.visibleToEmployee ? "Yes" : "No"}</TableCell>
                  <TableCell>{d.createdAt.slice(0, 10)}</TableCell>
                  <TableCell className="flex justify-end gap-2">
                    <a
                      href={`/api/hrm/documents/${d.id}`}
                      className="inline-flex h-7 items-center rounded-lg border px-2.5 text-sm hover:bg-muted"
                      aria-label={`Download ${d.title}`}
                    >
                      Download
                    </a>
                    {canManage && (
                      <ConfirmDialog
                        trigger={
                          <Button variant="destructive" size="sm" aria-label={`Delete ${d.title}`}>
                            Delete
                          </Button>
                        }
                        title={`Delete ${d.title}?`}
                        description="The document and its file will be permanently deleted."
                        confirmLabel="Delete document"
                        destructive
                        onConfirm={() => deleteDocumentAction(employeeId, d.id)}
                      />
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {canManage && (
        <details className="rounded-xl border p-4">
          <summary className="cursor-pointer text-sm font-medium">Upload document</summary>
          <ActionForm
            key={formKey}
            onSuccess={() => setFormKey((k) => k + 1)}
            action={uploadDocumentAction}
            submitLabel="Upload document"
            pendingLabel="Uploading..."
            hidden={{ employeeId }}
            className="mt-4 max-w-md"
          >
            <FormField name="title" label="Title" required maxLength={200} />
            <div className="grid gap-1.5">
              <Label htmlFor={typeId}>Type</Label>
              <select id={typeId} name="type" defaultValue="other" className="h-9 rounded-lg border bg-background px-2 text-sm">
                {TYPES.map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <FormField name="file" label="File" type="file" required hint="PDF, PNG, JPEG or WebP, up to 5 MB." />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="visibleToEmployee" />
              Visible to the employee
            </label>
          </ActionForm>
        </details>
      )}
    </div>
  );
}
