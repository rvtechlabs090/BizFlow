import type { Tx } from "../db/client";

/** An outbox event as handed to handlers. `payload` is whatever `publishEvent` stored. */
export type OutboxEvent = { id: string; tenantId: string; type: string; payload: unknown };

/**
 * Runs inside the event's tenant transaction (in a savepoint); must use only `tx`.
 * Delivery is at-least-once, so handlers MUST be idempotent. Audit rows written here use a null actor.
 */
export type EventHandler = (tx: Tx, event: OutboxEvent) => Promise<void>;

type Entry = { name: string; handler: EventHandler };

const registry = new Map<string, Map<string, Entry>>();

/** Registers a handler for an event type; re-registering the same `(type, name)` replaces it. */
export function registerEventHandler(type: string, name: string, handler: EventHandler): void {
  let byName = registry.get(type);
  if (!byName) registry.set(type, (byName = new Map()));
  byName.set(name, { name, handler });
}

export function listRegisteredTypes(): string[] {
  return [...registry.entries()].filter(([, m]) => m.size > 0).map(([t]) => t);
}

export function listEventHandlers(type: string): readonly Entry[] {
  return [...(registry.get(type)?.values() ?? [])];
}

/** Tests only. */
export function clearEventHandlers(): void {
  registry.clear();
}
