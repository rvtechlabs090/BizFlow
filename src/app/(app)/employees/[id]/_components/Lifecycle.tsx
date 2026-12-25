"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  cancelLifecycleCaseAction,
  completeLifecycleCaseAction,
  confirmProbationAction,
  startLifecycleCaseAction,
  toggleChecklistItemAction,
} from "../../actions";
import { formatIsoDate, humanize } from "../../_components/helpers";

type Item = { key: string; label: string; done: boolean };
export type CaseView = {
  id: string;
  type: "onboarding" | "resignation" | "termination";
  status: "open" | "completed" | "cancelled";
  noticeDate: string | null;
  lastWorkingDay: string | null;
  reason: string | null;
  checklist: Item[];
  completedAt: string | null;
  exitStatus: string | null;
  createdAt: string;
};

const EXITED = ["resigned", "terminated", "retired"];

function Checklist({ employeeId, c, canManage }: { employeeId: string; c: CaseView; canManage: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const editable = canManage && c.status === "open";
  return (
    <div className="grid gap-1">
      <ul className="grid gap-1" aria-label={`${humanize(c.type)} checklist`}>
        {c.checklist.map((i) => (
          <li key={i.key} className="flex items-center gap-2 text-sm">
            <input
              id={`${c.id}-${i.key}`}
              type="checkbox"
              checked={i.done}
              disabled={!editable || pending}
              onChange={(ev) =>
                start(async () => {
                  const r = await toggleChecklistItemAction(employeeId, c.id, i.key, ev.target.checked);
                  setError(r.ok ? null : r.message);
                })
              }
            />
            <label htmlFor={`${c.id}-${i.key}`}>{i.label}</label>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function OpenCase({ employeeId, c, canManage, linkedMembership }: { employeeId: string; c: CaseView; canManage: boolean; linkedMembership: boolean }) {
  const [exitStatus, setExitStatus] = useState("resigned");
  const isExit = c.type !== "onboarding";
  return (
    <div className="grid gap-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{humanize(c.type)}</h3>
        <Badge variant="secondary">Open</Badge>
        {isExit && <span className="text-sm text-muted-foreground">Last working day {formatIsoDate(c.lastWorkingDay)}</span>}
      </div>
      {c.reason && <p className="text-sm text-muted-foreground">Reason: {c.reason}</p>}
      <Checklist employeeId={employeeId} c={c} canManage={canManage} />
      {canManage && (
        <div className="grid gap-3">
          {isExit && linkedMembership && (
            <p className="rounded-lg border px-3 py-2 text-sm" role="note">
              This employee has a linked login. Their login stays enabled with its current permissions until you disable it in{" "}
              <Link href="/settings/users" className="underline">
                Users
              </Link>
              . Completing the exit removes only their department and branch scope.
            </p>
          )}
          {c.type === "resignation" && (
            <div className="grid max-w-xs gap-1">
              <label htmlFor={`exit-${c.id}`} className="text-sm font-medium">
                Exit as
              </label>
              <select
                id={`exit-${c.id}`}
                value={exitStatus}
                onChange={(e) => setExitStatus(e.target.value)}
                className="h-9 rounded-lg border bg-background px-2 text-sm"
              >
                <option value="resigned">Resigned</option>
                <option value="retired">Retired</option>
              </select>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <ConfirmDialog
              trigger={<Button>{isExit ? "Complete exit" : "Complete onboarding"}</Button>}
              title={isExit ? "Complete this exit?" : "Complete onboarding?"}
              description={
                isExit
                  ? "The employee will be marked as left and the record becomes read-only. Departments they head will have no head, and their direct reports must be reassigned manually."
                  : "Every checklist item must be done."
              }
              confirmLabel={isExit ? "Complete exit" : "Complete"}
              destructive={isExit}
              onConfirm={() => completeLifecycleCaseAction(employeeId, c.id, c.type === "resignation" ? exitStatus : undefined)}
            />
            <ConfirmDialog
              trigger={<Button variant="outline">Cancel case</Button>}
              title="Cancel this case?"
              description={isExit ? "The employee returns to active status." : "The checklist will be discarded."}
              confirmLabel="Cancel case"
              cancelLabel="Keep open"
              onConfirm={() => cancelLifecycleCaseAction(employeeId, c.id)}
            />
          </div>
        </div>
      )}
    </div>
  );
}

export function Lifecycle({
  employeeId,
  status,
  employmentType,
  joinedOn,
  linkedMembership,
  cases,
  canManage,
}: {
  employeeId: string;
  status: string;
  employmentType: string;
  joinedOn: string;
  linkedMembership: boolean;
  cases: CaseView[];
  canManage: boolean;
}) {
  const [formKey, setFormKey] = useState(0);
  const [type, setType] = useState("onboarding");
  const exited = EXITED.includes(status);
  const open = cases.filter((c) => c.status === "open");
  const past = cases.filter((c) => c.status !== "open");
  const isExitType = type !== "onboarding";
  return (
    <div className="grid gap-4">
      {open.length === 0 && <p className="text-sm text-muted-foreground">No open cases.</p>}
      {open.map((c) => (
        <OpenCase key={c.id} employeeId={employeeId} c={c} canManage={canManage && !exited} linkedMembership={linkedMembership} />
      ))}

      {canManage && !exited && employmentType === "probation" && (
        <details className="rounded-xl border p-4">
          <summary className="cursor-pointer text-sm font-medium">Confirm probation</summary>
          <ActionForm
            action={confirmProbationAction}
            submitLabel="Confirm probation"
            pendingLabel="Confirming..."
            hidden={{ employeeId }}
            className="mt-4 max-w-md"
          >
            <FormField name="confirmedOn" label="Confirmed on" type="date" required hint={`Between ${formatIsoDate(joinedOn)} and today.`} />
          </ActionForm>
        </details>
      )}

      {canManage && !exited && (
        <details className="rounded-xl border p-4">
          <summary className="cursor-pointer text-sm font-medium">Start a case</summary>
          <ActionForm
            key={formKey}
            onSuccess={() => setFormKey((k) => k + 1)}
            action={startLifecycleCaseAction}
            submitLabel="Start case"
            pendingLabel="Starting..."
            hidden={{ employeeId }}
            className="mt-4 max-w-md"
          >
            <div className="grid gap-1">
              <label htmlFor="case-type" className="text-sm font-medium">
                Case type
              </label>
              <select
                id="case-type"
                name="type"
                value={type}
                onChange={(e) => setType(e.target.value)}
                className="h-9 rounded-lg border bg-background px-2 text-sm"
              >
                <option value="onboarding">Onboarding</option>
                <option value="resignation">Resignation</option>
                <option value="termination">Termination</option>
              </select>
            </div>
            {isExitType && (
              <>
                <FormField name="noticeDate" label="Notice date" type="date" />
                <FormField name="lastWorkingDay" label="Last working day" type="date" required />
                <FormField name="reason" label="Reason" maxLength={1000} />
              </>
            )}
          </ActionForm>
        </details>
      )}

      {past.length > 0 && (
        <div className="grid gap-2">
          <h3 className="text-sm font-medium">Past cases</h3>
          <ul className="grid gap-1 text-sm">
            {past.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-2">
                <span>{humanize(c.type)}</span>
                <Badge variant="outline">{humanize(c.status)}</Badge>
                {c.exitStatus && <span className="text-muted-foreground">{humanize(c.exitStatus)}</span>}
                {c.lastWorkingDay && <span className="text-muted-foreground">last day {formatIsoDate(c.lastWorkingDay)}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
