"use client";

import { useContext, useEffect, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ActionForm, FormStateContext } from "@/components/forms/ActionForm";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { applyLeaveAction, previewLeaveAction, type PreviewData } from "../actions";
import { balanceAfter, formatDays, formatIsoDate } from "./helpers";

export type TypeOption = {
  id: string;
  name: string;
  code: string;
  halfDayAllowed: boolean;
  requiresDocumentAfterDays: number | null;
  /** Remaining balance for the applicant (own record only; null when unknown). */
  available: number | null;
  unlimited: boolean;
};
export type EmployeeOption = { id: string; label: string };

const controlClass =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/30";

function useFieldError(name: string): string | undefined {
  const state = useContext(FormStateContext);
  return state && !state.ok ? state.fieldErrors?.[name] : undefined;
}

function Row({ name, label, hint, children }: { name: string; label: string; hint?: string; children: (p: { id: string; invalid: boolean; describedBy?: string }) => React.ReactNode }) {
  const id = useId();
  const error = useFieldError(name);
  const describedBy = [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children({ id, invalid: !!error, describedBy })}
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      <p id={`${id}-error`} aria-live="polite" className="text-xs text-destructive">
        {error}
      </p>
    </div>
  );
}

function Fields({ types, employees, ownEmployee }: { types: TypeOption[]; employees?: EmployeeOption[]; ownEmployee: boolean }) {
  const state = useContext(FormStateContext);
  const echo = state && !state.ok ? (state.values ?? {}) : {};
  const [employeeId, setEmployeeId] = useState(echo.employeeId ?? "");
  const [typeId, setTypeId] = useState(echo.leaveTypeId ?? "");
  const [from, setFrom] = useState(echo.fromDate ?? "");
  const [to, setTo] = useState(echo.toDate ?? "");
  const [half, setHalf] = useState(echo.halfDayPart ?? "");
  const [reason, setReason] = useState(echo.reason ?? "");
  const [preview, setPreview] = useState<{ key: string; result: PreviewData | { error: string } } | null>(null);

  const type = types.find((t) => t.id === typeId);
  const single = !!from && (!to || to === from);
  const halfAvailable = !!type?.halfDayAllowed && single;
  const effectiveHalf = halfAvailable ? half : "";
  const key = `${employeeId}|${typeId}|${from}|${to || from}|${effectiveHalf}`;
  const ready = /^\d{4}-\d{2}-\d{2}$/.test(from) && (!to || /^\d{4}-\d{2}-\d{2}$/.test(to)) && (!to || to >= from);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const r = await previewLeaveAction({ from, to: to || from, half: !!effectiveHalf, leaveTypeId: typeId, employeeId });
      if (!cancelled) setPreview({ key, result: r.ok ? r.data! : { error: r.message } });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key, ready, from, to, effectiveHalf, typeId, employeeId]);

  const current = preview && preview.key === key && ready ? preview.result : null;
  const ok = current && !("error" in current) ? current : null;
  // For another employee the balance comes from the server preview; for yourself the page already knows it.
  const available = ok && ok.available !== null ? ok.available : employeeId ? null : (type?.available ?? null);
  const unlimited = ok && ok.available !== null ? ok.unlimited : (type?.unlimited ?? false);
  const after = ok ? balanceAfter(available, ok.days, unlimited) : null;

  return (
    <>
      {employees && (
        <Row name="employeeId" label="Apply on behalf of" hint="Leave blank to apply for yourself.">
          {({ id, invalid, describedBy }) => (
            <select id={id} name="employeeId" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} aria-invalid={invalid || undefined} aria-describedby={describedBy} className={controlClass}>
              <option value="">{ownEmployee ? "Myself" : "Choose an employee"}</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label}
                </option>
              ))}
            </select>
          )}
        </Row>
      )}
      <Row name="leaveTypeId" label="Leave type">
        {({ id, invalid, describedBy }) => (
          <select id={id} name="leaveTypeId" value={typeId} onChange={(e) => setTypeId(e.target.value)} aria-invalid={invalid || undefined} aria-describedby={describedBy} className={controlClass} required>
            <option value="">Choose a leave type</option>
            {types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {!employeeId && t.available !== null && !t.unlimited ? ` (${formatDays(t.available)} left)` : ""}
              </option>
            ))}
          </select>
        )}
      </Row>
      {type?.requiresDocumentAfterDays != null && (
        <p className="text-sm text-muted-foreground">
          A medical certificate or other document is needed for more than {type.requiresDocumentAfterDays} day{type.requiresDocumentAfterDays === 1 ? "" : "s"}. Document upload is not available yet, so keep it for HR.
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Row name="fromDate" label="From">
          {({ id, invalid, describedBy }) => (
            <Input id={id} name="fromDate" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-invalid={invalid || undefined} aria-describedby={describedBy} required />
          )}
        </Row>
        <Row name="toDate" label="To" hint="Leave blank for a single day.">
          {({ id, invalid, describedBy }) => (
            <Input id={id} name="toDate" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-invalid={invalid || undefined} aria-describedby={describedBy} />
          )}
        </Row>
      </div>
      {halfAvailable ? (
        <Row name="halfDayPart" label="Half day">
          {({ id, invalid, describedBy }) => (
            <select id={id} name="halfDayPart" value={half} onChange={(e) => setHalf(e.target.value)} aria-invalid={invalid || undefined} aria-describedby={describedBy} className={controlClass}>
              <option value="">Full day</option>
              <option value="first">First half</option>
              <option value="second">Second half</option>
            </select>
          )}
        </Row>
      ) : (
        <input type="hidden" name="halfDayPart" value="" />
      )}
      <Row name="reason" label="Reason (optional)" hint={`${reason.length}/500`}>
        {({ id, invalid, describedBy }) => (
          <textarea
            id={id}
            name="reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            rows={3}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            className="w-full rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/30"
          />
        )}
      </Row>
      <div role="status" aria-live="polite" className="rounded-lg border bg-muted/40 px-3 py-2 text-sm">
        {!ready ? (
          "Choose the dates to see how many working days this request counts. The final count is checked when you submit."
        ) : !current ? (
          "Checking the dates..."
        ) : "error" in current ? (
          <span className="text-destructive">{current.error}</span>
        ) : (
          <div className="grid gap-1">
            <p>
              <span className="font-medium">{formatDays(current.days)}</span> counted ({formatIsoDate(from)}
              {to && to !== from ? ` to ${formatIsoDate(to)}` : ""}).
            </p>
            {current.nonWorkingReasons.length > 0 && (
              <p className="text-muted-foreground">
                Not counted: {current.nonWorkingReasons.map((r) => `${formatIsoDate(r.date)} (${r.reason})`).join(", ")}
              </p>
            )}
            {current.warnings.map((w) => (
              <p key={w} className="text-destructive">
                {w}
              </p>
            ))}
            {after && (
              <p className={after.ok ? undefined : "text-destructive"}>
                {unlimited ? `Balance after this request: ${formatDays(after.value)} (no limit for this type)` : `Balance after this request: ${formatDays(after.value)}${after.ok ? "" : ", not enough"}`}
              </p>
            )}
            {current.days === 0 && <p className="text-destructive">These dates contain no working days, so the request would be refused.</p>}
          </div>
        )}
      </div>
    </>
  );
}

export function ApplyForm({ types, employees, ownEmployee }: { types: TypeOption[]; employees?: EmployeeOption[]; ownEmployee: boolean }) {
  const router = useRouter();
  return (
    <ActionForm
      action={applyLeaveAction}
      submitLabel="Submit request"
      pendingLabel="Submitting..."
      onSuccess={() => {
        toast.success("Leave request submitted");
        router.push("/leave");
      }}
    >
      <Fields types={types} employees={employees} ownEmployee={ownEmployee} />
    </ActionForm>
  );
}
