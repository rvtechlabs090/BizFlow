import { logger } from "@/lib/logger";
import { getAppDb, type Db } from "../db/client";
import { withTenant } from "../tenancy/withTenant";
import {
  countPoisoned,
  countUnhandled,
  incrementAttempts,
  listActiveTenantIds,
  lockPendingEvents,
  markEventProcessed,
} from "./repo/outboxRepo";
import { listEventHandlers, listRegisteredTypes } from "./registry";

export const MAX_ATTEMPTS = 5;
const DEFAULT_LIMIT_PER_TENANT = 100;

export type OutboxBatchResult = {
  tenants: number;
  processed: number;
  /** Handler failures during this run (each failed event counts once). */
  failed: number;
  /** Unprocessed events that have used up `MAX_ATTEMPTS` (left for manual attention). */
  poisoned: number;
  /** Pending events whose type has no registered handler; left untouched (not processed, no attempt). */
  skippedUnhandled: number;
};

/** Error class and pg code only: pg messages can embed row values (personal data). */
export function safeErr(err: unknown): { error: string; code?: string } {
  const e = err as { name?: unknown; code?: unknown; cause?: { code?: unknown } } | null;
  const code = e?.cause?.code ?? e?.code;
  return {
    error: typeof e?.name === "string" ? e.name : "Error",
    ...(typeof code === "string" ? { code } : {}),
  };
}

/**
 * Processes pending outbox events of every active tenant (or `tenantIds`), each tenant in its own
 * `withTenant` transaction. Each event's handlers run in a savepoint: any failure rolls back that
 * event's handler writes, bumps `attempts`, and moves on. Delivery is at-least-once: handlers must
 * be idempotent. Events whose type has no registered handler are left untouched. Payloads are never logged.
 */
export async function processOutboxBatch(
  opts: { db?: Db; limitPerTenant?: number; tenantIds?: string[] } = {},
): Promise<OutboxBatchResult> {
  const db = opts.db ?? getAppDb();
  const limit = opts.limitPerTenant ?? DEFAULT_LIMIT_PER_TENANT;
  const tenantIds = opts.tenantIds ?? (await listActiveTenantIds(db));
  const result: OutboxBatchResult = { tenants: 0, processed: 0, failed: 0, poisoned: 0, skippedUnhandled: 0 };

  const types = listRegisteredTypes();
  for (const tenantId of tenantIds) {
    result.tenants++;
    try {
      await withTenant(
        tenantId,
        async (tx) => {
          const events = await lockPendingEvents(tx, MAX_ATTEMPTS, limit, types);
          for (const ev of events) {
            const handlers = listEventHandlers(ev.type);
            let failedHandler: string | undefined;
            let failure: { error: string; code?: string } | undefined;
            try {
              await tx.transaction(async (sp) => {
                for (const h of handlers) {
                  failedHandler = h.name;
                  await h.handler(sp, ev);
                }
              });
            } catch (err) {
              failure = safeErr(err);
            }
            if (!failure) {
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
                ...failure,
              });
            }
          }
          result.poisoned += await countPoisoned(tx, MAX_ATTEMPTS);
          result.skippedUnhandled += await countUnhandled(tx, types);
        },
        db,
      );
    } catch (err) {
      result.failed++;
      logger.error("outbox tenant batch failed", { tenantId, ...safeErr(err) });
    }
  }
  if (result.poisoned > 0) {
    logger.error("outbox has poisoned events", { poisoned: result.poisoned });
  }
  return result;
}
