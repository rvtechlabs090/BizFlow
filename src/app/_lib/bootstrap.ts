import "server-only";
import { registerContextEnricher } from "@/modules/core";
import { hrmContextEnricher } from "@/modules/hrm";
import { registerEventHandlers } from "./eventBootstrap";

// Module wiring that must exist before any request context is loaded (idempotent by name).
registerContextEnricher(hrmContextEnricher);
registerEventHandlers();
