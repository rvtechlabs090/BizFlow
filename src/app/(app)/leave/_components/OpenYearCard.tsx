"use client";

import { useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { LeaveYearPreview, LeaveYearResult } from "@/modules/hrm";
import { openLeaveYearAction, previewLeaveYearAction } from "../actions";
import { formatDays } from "./helpers";

/** HR: preview, then open a leave year (creates the missing balances). Only the current or next year. */
export function OpenYearCard({ currentYear }: { currentYear: number }) {
  const [year, setYear] = useState(currentYear);
  const [preview, setPreview] = useState<LeaveYearPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LeaveYearResult | null>(null);
  const [pending, start] = useTransition();

  function pick(y: number) {
    setYear(y);
    setPreview(null);
    setResult(null);
    setError(null);
  }
  function runPreview() {
    setResult(null);
    start(async () => {
      const r = await previewLeaveYearAction(year);
      setError(r.ok ? null : r.message);
      setPreview(r.ok ? (r.data ?? null) : null);
    });
  }

  return (
    <section className="grid gap-3 rounded-xl border p-4" aria-labelledby="open-year-heading">
      <h2 id="open-year-heading" className="text-lg font-medium">
        Open a leave year
      </h2>
      <p className="text-sm text-muted-foreground">
        Creates the missing balances for everyone for the chosen year. Carry-forward is a snapshot of the previous year&apos;s remaining days at the time each balance is created; HR can correct it afterwards with Adjust. Running it again never changes existing balances.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1.5">
          <Label htmlFor="open-year">Year</Label>
          <select
            id="open-year"
            value={year}
            onChange={(e) => pick(Number(e.target.value))}
            className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
          >
            <option value={currentYear}>{currentYear} (current)</option>
            <option value={currentYear + 1}>{currentYear + 1} (next)</option>
          </select>
        </div>
        <Button type="button" variant="outline" onClick={runPreview} disabled={pending}>
          {pending ? "Checking..." : "Preview"}
        </Button>
      </div>
      <div role="status" aria-live="polite" className="text-sm">
        {error && <p className="text-destructive">{error}</p>}
        {preview && (
          <div className="grid gap-1">
            <p>
              {preview.year}: {preview.balancesToCreate} balance{preview.balancesToCreate === 1 ? "" : "s"} to create for {preview.employees} employee{preview.employees === 1 ? "" : "s"}, carrying forward {formatDays(preview.carryForwardTotal)} in total.
            </p>
            <p className="text-muted-foreground">{preview.carryForwardNote}</p>
          </div>
        )}
        {result && (
          <p>
            Opened {year}: {result.created} balance{result.created === 1 ? "" : "s"} created, {result.skippedExisting} already existed.
          </p>
        )}
      </div>
      {preview && (
        <div>
          <ConfirmDialog
            trigger={<Button type="button">Open {preview.year}</Button>}
            title={`Open leave year ${preview.year}?`}
            description={`This creates ${preview.balancesToCreate} balance${preview.balancesToCreate === 1 ? "" : "s"} with ${formatDays(preview.carryForwardTotal)} carried forward. Existing balances are not changed.`}
            confirmLabel="Open year"
            onConfirm={async () => {
              const r = await openLeaveYearAction(preview.year);
              if (r.ok) {
                setResult(r.data ?? null);
                setPreview(null);
              }
              return r;
            }}
          />
        </div>
      )}
    </section>
  );
}
