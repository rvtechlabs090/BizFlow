// Event-handler wiring shared by the app, scripts/process-events.ts and the internal events route.
// Deliberately no `server-only` import: it must load under tsx. Idempotent (handlers are keyed by
// type and name), so every entry point may call it.

import { registerHrmEventHandlers } from "@/modules/hrm";

export function registerEventHandlers(): void {
  // --- hrm handlers (Phase 2B Task 6) ---
  registerHrmEventHandlers();
  // --- end hrm handlers ---
}
