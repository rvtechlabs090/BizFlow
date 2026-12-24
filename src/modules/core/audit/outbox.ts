import type { Tx } from "../db/client";
import { insertOutboxEvent } from "./repo/auditRepo";

/**
 * Writes an outbox event on `tx`, in the same transaction as the change it announces.
 * `tx` must be scoped by `withTenant`; RLS rejects a `tenantId` that differs from that context.
 * The payload is stored as given and is NOT redacted: it must never contain secrets, and it must be
 * JSON-serializable (no bigint, no cycles).
 */
export async function publishEvent(
  tx: Tx,
  tenantId: string,
  type: string,
  payload: unknown,
): Promise<void> {
  await insertOutboxEvent(tx, { tenantId, type, payload });
}
