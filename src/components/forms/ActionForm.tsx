"use client";

import {
  createContext,
  useActionState,
  useContext,
  useEffect,
  useId,
  useRef,
  type ReactNode,
} from "react";
import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { FormState } from "@/app/_lib/actionResult";

export const FormStateContext = createContext<FormState>(null);

/**
 * Form bound to a server action `(prev: FormState, formData: FormData) => Promise<FormState>`.
 * Children (FormField etc.) read field errors and echoed values from context. On failure the first
 * invalid field (or the error summary) receives focus; the summary is an aria-live alert. When the
 * action returns `{ ok: true }` and `success` is given, `success` replaces the form.
 */
export function ActionForm({
  action,
  submitLabel,
  pendingLabel,
  success,
  hidden,
  children,
  footer,
  className,
  onSuccess,
}: {
  action: (prev: FormState, formData: FormData) => Promise<FormState>;
  submitLabel: string;
  pendingLabel?: string;
  success?: ReactNode;
  /** hidden inputs (e.g. a token or the `next` redirect target) */
  hidden?: Record<string, string>;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
  /** called once after each successful submit (e.g. to close a dialog) */
  onSuccess?: () => void;
}) {
  const [state, formAction] = useActionState(action, null);
  const formRef = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!state || state.ok) return;
    const invalid = formRef.current?.querySelector<HTMLElement>("[aria-invalid='true']");
    (invalid ?? summaryRef.current)?.focus();
  }, [state]);

  const onSuccessRef = useRef(onSuccess);
  useEffect(() => {
    onSuccessRef.current = onSuccess;
  });
  useEffect(() => {
    if (state?.ok === true) onSuccessRef.current?.();
  }, [state]);

  if (state?.ok && success) return <>{success}</>;

  return (
    <FormStateContext.Provider value={state}>
      <form ref={formRef} action={formAction} className={cn("grid gap-4", className)} noValidate>
        {hidden &&
          Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <div ref={summaryRef} tabIndex={-1} role="alert" aria-live="assertive" className="outline-none">
          {state && !state.ok && (
            <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {state.message}
            </p>
          )}
        </div>
        {state?.ok && state.message && (
          <p role="status" className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-sm">
            {state.message}
          </p>
        )}
        {children}
        <SubmitButton label={submitLabel} pendingLabel={pendingLabel} />
        {footer}
      </form>
    </FormStateContext.Provider>
  );
}

export function SubmitButton({
  label,
  pendingLabel,
  className,
}: {
  label: string;
  pendingLabel?: string;
  className?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="lg" disabled={pending} aria-disabled={pending} className={className}>
      {pending ? (pendingLabel ?? "Please wait...") : label}
    </Button>
  );
}

/** Label + input + inline error, wired with aria-invalid / aria-describedby. */
export function FormField({
  name,
  label,
  type = "text",
  autoComplete,
  required,
  hint,
  defaultValue,
  placeholder,
  maxLength,
}: {
  name: string;
  label: string;
  type?: string;
  autoComplete?: string;
  required?: boolean;
  hint?: string;
  defaultValue?: string;
  placeholder?: string;
  maxLength?: number;
}) {
  const state = useContext(FormStateContext);
  const id = useId();
  const error = state && !state.ok ? state.fieldErrors?.[name] : undefined;
  const echoed = state && !state.ok ? state.values?.[name] : undefined;
  const describedBy = [error ? `${id}-error` : null, hint ? `${id}-hint` : null]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name={name}
        type={type}
        autoComplete={autoComplete}
        required={required}
        placeholder={placeholder}
        maxLength={maxLength}
        defaultValue={echoed ?? defaultValue}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
      />
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      <p id={`${id}-error`} aria-live="polite" className="min-h-0 text-xs text-destructive">
        {error}
      </p>
    </div>
  );
}
