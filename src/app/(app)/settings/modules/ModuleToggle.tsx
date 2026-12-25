"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { setModuleEnabledAction } from "./actions";

export function ModuleToggle({
  code,
  name,
  enabled,
  disabledReason,
}: {
  code: string;
  name: string;
  enabled: boolean;
  /** why the toggle is unavailable (shown next to the button and as its description) */
  disabledReason?: string;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const reasonId = `reason-${code}`;
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        variant={enabled ? "outline" : "default"}
        size="sm"
        disabled={pending || !!disabledReason}
        aria-describedby={disabledReason || error ? reasonId : undefined}
        aria-label={`${enabled ? "Disable" : "Enable"} ${name}`}
        onClick={() =>
          start(async () => {
            setError(null);
            const r = await setModuleEnabledAction(code, !enabled);
            if (r.ok) toast.success(`${name} ${enabled ? "disabled" : "enabled"}`);
            else setError(r.message);
          })
        }
      >
        {pending ? "Working..." : enabled ? "Disable" : "Enable"}
      </Button>
      {(disabledReason || error) && (
        <p id={reasonId} role={error ? "alert" : undefined} className="max-w-56 text-right text-xs text-muted-foreground">
          <span className={error ? "text-destructive" : undefined}>{error ?? disabledReason}</span>
        </p>
      )}
    </div>
  );
}
