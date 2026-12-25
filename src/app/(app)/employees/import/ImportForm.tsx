"use client";

import Link from "next/link";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ActionResult } from "../../../_lib/actionResult";
import type { ImportPreview } from "@/modules/hrm";
import { commitImportAction, previewImportAction } from "./actions";

const MAX_BYTES = 1_048_576;

type View =
  | { kind: "idle" }
  | { kind: "preview"; preview: ImportPreview }
  | { kind: "failed"; messages: string[] }
  | { kind: "done"; message: string };

function failureMessages(r: Extract<ActionResult<unknown>, { ok: false }>): string[] {
  const fields = Object.values(r.fieldErrors ?? {});
  return fields.length > 0 ? fields : [r.message];
}

export function ImportForm() {
  const id = useId();
  const [file, setFile] = useState<File | null>(null);
  const [createMissing, setCreateMissing] = useState(false);
  const [view, setView] = useState<View>({ kind: "idle" });
  const [pending, startTransition] = useTransition();

  const build = async (): Promise<FormData | null> => {
    if (!file) {
      setView({ kind: "failed", messages: ["Choose a CSV file first."] });
      return null;
    }
    if (file.size > MAX_BYTES) {
      setView({ kind: "failed", messages: ["The file is larger than 1 MiB."] });
      return null;
    }
    const fd = new FormData();
    fd.set("csv", await file.text());
    if (createMissing) fd.set("createMissing", "on");
    return fd;
  };

  const check = () =>
    startTransition(async () => {
      const fd = await build();
      if (!fd) return;
      const r = await previewImportAction(fd);
      setView(r.ok && r.data ? { kind: "preview", preview: r.data } : r.ok ? { kind: "idle" } : { kind: "failed", messages: failureMessages(r) });
    });

  const commit = () =>
    startTransition(async () => {
      const fd = await build();
      if (!fd) return;
      const r = await commitImportAction(fd);
      if (r.ok) {
        setView({ kind: "done", message: r.message ?? "Imported." });
        return;
      }
      // The data may have changed since the check: show the current state of the file.
      const again = await previewImportAction(fd);
      setView(
        again.ok && again.data && again.data.errors.length > 0
          ? { kind: "preview", preview: again.data }
          : { kind: "failed", messages: failureMessages(r) },
      );
    });

  const p = view.kind === "preview" ? view.preview : null;
  return (
    <div className="grid gap-4 max-w-3xl">
      <div className="grid gap-2">
        <Label htmlFor={`${id}-file`}>CSV file</Label>
        <Input
          id={`${id}-file`}
          type="file"
          accept=".csv,text/csv"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setView({ kind: "idle" });
          }}
        />
        <p className="text-sm text-muted-foreground">
          Need the format? <a className="underline" href="/api/hrm/import-template">Download the template</a>. Bank details cannot be
          imported.
        </p>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={createMissing}
          onChange={(e) => {
            setCreateMissing(e.target.checked);
            setView({ kind: "idle" });
          }}
        />
        Create departments and designations that do not exist yet
      </label>
      <div className="flex gap-2">
        <Button type="button" onClick={check} disabled={pending} aria-disabled={pending}>
          {pending ? "Please wait..." : "Check file"}
        </Button>
        {p && p.errors.length === 0 && p.toCreate > 0 && (
          <Button type="button" variant="outline" onClick={commit} disabled={pending} aria-disabled={pending}>
            Import {p.toCreate} {p.toCreate === 1 ? "employee" : "employees"}
          </Button>
        )}
      </div>

      <div role="status" aria-live="polite">
        {view.kind === "done" && (
          <p className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-sm">
            {view.message} <Link className="underline" href="/employees">View employees</Link>
          </p>
        )}
      </div>
      <div role="alert">
        {view.kind === "failed" && (
          <ul className="list-disc rounded-lg border border-destructive/30 bg-destructive/10 px-6 py-2 text-sm text-destructive">
            {view.messages.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        )}
      </div>

      {p && (
        <div className="grid gap-3" data-testid="import-preview">
          <p className="text-sm">
            {p.rowCount} rows read; {p.toCreate} ready to import.
            {p.newDepartments.length > 0 && <> New departments: {p.newDepartments.join(", ")}.</>}
            {p.newDesignations.length > 0 && <> New designations: {p.newDesignations.join(", ")}.</>}
          </p>
          {p.errors.length > 0 && (
            <div className="overflow-x-auto rounded-xl border">
              <Table>
                <caption className="sr-only">Problems found in the file</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead>Row</TableHead>
                    <TableHead>Column</TableHead>
                    <TableHead>Problem</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {p.errors.map((e, i) => (
                    <TableRow key={i}>
                      <TableCell>{e.row === 0 ? "-" : e.row}</TableCell>
                      <TableCell>{e.field}</TableCell>
                      <TableCell>{e.message}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
