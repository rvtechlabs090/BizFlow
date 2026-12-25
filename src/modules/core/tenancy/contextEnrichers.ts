import type { Tx } from "../db/client";

/** Extra request-context data supplied by other modules (e.g. hrm: departments/branches). */
export type ContextEnrichment = {
  departmentIds?: readonly string[];
  branchIds?: readonly string[];
};

export type ContextEnricher = {
  name: string;
  /** Runs inside the same tenant transaction that loads the grants; must use only `tx`. */
  load(tx: Tx, input: { membershipId: string; employeeId?: string }): Promise<ContextEnrichment>;
};

const registry = new Map<string, ContextEnricher>();

/** Registers an enricher; re-registering the same `name` replaces it. */
export function registerContextEnricher(e: ContextEnricher): void {
  registry.set(e.name, e);
}

export function listContextEnrichers(): readonly ContextEnricher[] {
  return [...registry.values()];
}

/** Tests only. */
export function clearContextEnrichers(): void {
  registry.clear();
}
