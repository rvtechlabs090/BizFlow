import { logger } from "@/lib/logger";
import { getAppDb, type Db } from "../db/client";
import { withTenant } from "../tenancy/withTenant";
import {
  countPoisoned,
  incrementAttempts,
  listActiveTenantIds,
  lockPendingEvents,
  markEventProcessed,
} from "./repo/outboxRepo";
import { listEventHandlers } from "./registry";

export const MAX_ATTEMPTS = 5;
const DEFAULT_LIMIT_PER_TENANT = 100;

export type OutboxBatchResult = {
  tenants: number;
  processed: number;
  /** Handler failures during this run (each failed event counts once). */
  failed: number;
  /** Unprocessed events that have used up `MAX_ATTEMPTS` (left for manual attention). */
  poisoned: number;
};

/**
 * Processes pending outbox events of every active tenant (or `tenantIds`), each tenant in its own
 * `withTenant` transaction. Each event's handlers run in a savepoint: any failure rolls back that
 * event's handler writes, bumps `attempts`, and moves on. Delivery is at-least-once: handlers must
 * be idempotent. Events without handlers are marked processed. Payloads are never logged.
 */
export async function processOutboxBatch(
  opts: { db?: Db; limitPerTenant?: number; tenantIds?: string[] } = {},
): Promise<OutboxBatchResult> {
  const db = opts.db ?? getAppDb();
  const limit = opts.limitPerTenant ?? DEFAULT_LIMIT_PER_TENANT;
  const tenantIds = opts.tenantIds ?? (await listActiveTenantIds(db));
  const result: OutboxBatchResult = { tenants: 0, processed: 0, failed: 0, poisoned: 0 };

  for (const tenantId of tenantIds) {
    result.tenants++;
    await withTenant(
      tenantId,
      async (tx) => {
        const events = await lockPendingEvents(tx, MAX_ATTEMPTS, limit);
        for (const ev of events) {
          const handlers = listEventHandlers(ev.type);
          let failedHandler: string | undefined;
          let failedMessage = "";
          let ok = false;
          try {
            await tx.transaction(async (sp) => {
              for (const h of handlers) {
                failedHandler = h.name;
                await h.handler(sp, ev);
              }
            });
            ok = true;
          } catch (err) {
            failedMessage = err instanceof Error ? err.message : String(err);
          }
          if (ok) {
            await markEventProcessed(tx, ev.id);
            result.processed++;
          } else {
            const attempts = await incrementAttempts(tx, ev.id);
            result.failed++;
            logger.error("outbox handler failed", {
              type: ev.type,
              eventId: ev.id,
              tenantId,
              handler: failedHandler,
              attempts,
              message: failedMessage,
            });
          }
        }
        result.poisoned += await countPoisoned(tx, MAX_ATTEMPTS);
      },
      db,
    );
  }
  if (result.poisoned > 0) {
    logger.error("outbox has poisoned events", { poisoned: result.poisoned });
  }
  return result;
}
