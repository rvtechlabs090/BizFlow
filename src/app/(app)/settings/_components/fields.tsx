"use client";

import { useContext, useId } from "react";
import { FormStateContext } from "@/components/forms/ActionForm";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

const controlClass =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 aria-invalid:border-destructive dark:bg-input/30";

/** Native select wired into ActionForm field errors / echoed values. */
export function SelectField({
  name,
  label,
  options,
  defaultValue,
  hint,
}: {
  name: string;
  label: string;
  options: { value: string; label: string }[];
  defaultValue?: string;
  hint?: string;
}) {
  const state = useContext(FormStateContext);
  const id = useId();
  const error = state && !state.ok ? state.fieldErrors?.[name] : undefined;
  const echoed = state && !state.ok ? state.values?.[name] : undefined;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        name={name}
        defaultValue={echoed ?? defaultValue}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        className={controlClass}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {hint && !error && (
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

/** Single checkbox field. */
export function CheckboxField({
  name,
  label,
  defaultChecked,
  hint,
}: {
  name: string;
  label: string;
  defaultChecked?: boolean;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2">
      <input
        id={id}
        type="checkbox"
        name={name}
        defaultChecked={defaultChecked}
        className="mt-0.5 size-4 rounded border-input accent-primary"
      />
      <div className="grid gap-0.5">
        <Label htmlFor={id}>{label}</Label>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
    </div>
  );
}

/** Group of role checkboxes (`roleId` values) with a shared error line. */
export function RoleCheckboxes({
  roles,
  selected = [],
  legend = "Roles",
}: {
  roles: { id: string; name: string; description?: string | null }[];
  selected?: string[];
  legend?: string;
}) {
  const state = useContext(FormStateContext);
  const error = state && !state.ok ? state.fieldErrors?.roleIds : undefined;
  const id = useId();
  return (
    <fieldset className="grid gap-2" aria-describedby={error ? `${id}-error` : undefined}>
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <div className="grid max-h-56 gap-2 overflow-y-auto rounded-lg border p-3">
        {roles.map((r) => (
          <label key={r.id} className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              name="roleIds"
              value={r.id}
              defaultChecked={selected.includes(r.id)}
              aria-invalid={error ? true : undefined}
              className="mt-0.5 size-4 rounded border-input accent-primary"
            />
            <span className="grid">
              <span className="font-medium">{r.name}</span>
              {r.description && <span className="text-xs text-muted-foreground">{r.description}</span>}
            </span>
          </label>
        ))}
      </div>
      <p id={`${id}-error`} aria-live="polite" className={cn("text-xs text-destructive", !error && "hidden")}>
        {error}
      </p>
    </fieldset>
  );
}
