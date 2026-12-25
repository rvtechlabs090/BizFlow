import "server-only";
import type { ReactNode } from "react";
import { ForbiddenPanel } from "@/components/feedback/ForbiddenPanel";
import { ForbiddenError } from "@/lib/errors";

/**
 * Runs a page body and turns a core ForbiddenError (permission denied, module disabled) into the
 * 403 panel instead of the error boundary. Redirects and other errors propagate unchanged.
 */
export async function orForbidden(body: () => Promise<ReactNode>): Promise<ReactNode> {
  try {
    return await body();
  } catch (err) {
    if (err instanceof ForbiddenError) return <ForbiddenPanel />;
    throw err;
  }
}
