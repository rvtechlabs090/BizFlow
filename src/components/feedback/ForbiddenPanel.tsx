import { ShieldAlertIcon } from "lucide-react";
import { EmptyState } from "@/components/feedback/EmptyState";

/** "403" view: no detail about what exists, only that the caller may not see this page. */
export function ForbiddenPanel({ title = "You don't have access to this page" }: { title?: string }) {
  return (
    <div role="alert" data-testid="forbidden-panel">
      <EmptyState
        icon={<ShieldAlertIcon aria-hidden="true" />}
        title={title}
        description="Error 403. Ask a business owner or administrator for access if you need it."
      />
    </div>
  );
}
