import type { Db, Tx } from "../db/client";
import type { RequestContext } from "../tenancy/context";
import { redactForAudit } from "./redact";
import { insertAuditLog, insertPlatformAuditLog } from "./repo/auditRepo";

/** `userId` is null for system actions (outbox event handlers). */
export type AuditContext = Pick<RequestContext, "tenantId" | "ip" | "requestId" | "actingAsSupport"> & {
  userId: string | null;
};

export type AuditEvent = {
  action: string;
  entityType: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
};

export type PlatformAuditEvent = {
  actorUserId: string;
  action: string;
  entityType: string;
  entityId?: string;
  after?: unknown;
  ip: string;
};

/**
 * Appends a tenant audit row on `tx` (same transaction as the change). `tx` must be scoped by
 * `withTenant`; the tenant id is set explicitly from `ctx`, and RLS WITH CHECK rejects a mismatch.
 * `before`/`after` are redacted with `redactForAudit`.
 */
export async function recordAudit(tx: Tx, ctx: AuditContext, e: AuditEvent): Promise<void> {
  await insertAuditLog(tx, {
    tenantId: ctx.tenantId,
    actorUserId: ctx.userId,
    actingAsSupport: ctx.actingAsSupport,
    action: e.action,
    entityType: e.entityType,
    entityId: e.entityId,
    before: e.before === undefined ? undefined : redactForAudit(e.before),
    after: e.after === undefined ? undefined : redactForAudit(e.after),
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
}

/** Appends a platform-staff audit row to the global `platform_audit_logs` (no tenant context needed). */
export async function recordPlatformAudit(db: Db | Tx, e: PlatformAuditEvent): Promise<void> {
  await insertPlatformAuditLog(db, {
    actorUserId: e.actorUserId,
    action: e.action,
    entityType: e.entityType,
    entityId: e.entityId,
    after: e.after === undefined ? undefined : redactForAudit(e.after),
    ip: e.ip,
  });
}
