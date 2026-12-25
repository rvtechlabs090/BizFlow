import "server-only";
import { registerContextEnricher } from "@/modules/core";
import { hrmContextEnricher } from "@/modules/hrm";

// Module wiring that must exist before any request context is loaded (idempotent by name).
registerContextEnricher(hrmContextEnricher);
