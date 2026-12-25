import { z } from "zod";
import { ValidationError } from "@/lib/errors";
import { getAppDb, type Db } from "../db/client";
import { assertPermission } from "../authz/assert";
import type { RequestContext } from "../tenancy/context";
import { withTenant } from "../tenancy/withTenant";
import { redactForAudit } from "./redact";
import { pageAuditLogs } from "./repo/auditRepo";

export const AUDIT_MAX_PAGE_SIZE = 100;
/** Longest before/after JSON text returned per row. */
export const AUDIT_SUMMARY_MAX_CHARS = 2000;

export type AuditLogEntry = {
  id: string;
  at: Date;
  actorName: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  /** Redacted JSON text (truncated), null when the row has no before/after. */
  before: string | null;
  after: string | null;
};

const querySchema = z.object({
  page: z.number().int().catch(1),
  pageSize: z.number().int().catch(25),
  action: z.string().trim().max(100).optional(),
  from: z.date().optional(),
  to: z.date().optional(),
});

function summarize(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = JSON.stringify(redactForAudit(value));
  return text.length > AUDIT_SUMMARY_MAX_CHARS ? `${text.slice(0, AUDIT_SUMMARY_MAX_CHARS)}...` : text;
}

/**
 * Read-only audit log page for the caller's tenant (needs `core.audit.read`). Newest first, stable
 * by id. `page >= 1`, `pageSize` clamped to 1..100. `action` filters case-insensitively by substring
 * (wildcards literal); `from` is inclusive, `to` exclusive. A scope narrower than `all` only sees the
 * caller's own entries. Returns safe fields only: no ip, request id or user email; before/after are
 * re-redacted and returned as truncated JSON text.
 */
export async function listAuditLogs(
  ctx: RequestContext,
  q: { page: number; pageSize: number; action?: string; from?: Date; to?: Date },
  db: Db = getAppDb(),
): Promise<{ rows: AuditLogEntry[]; total: number }> {
  const scope = assertPermission(ctx, "core.audit.read");
  const parsed = querySchema.safeParse(q);
  if (!parsed.success) {
    const errors: Record<string, string[]> = {};
    for (const i of parsed.error.issues) (errors[i.path.join(".") || "_"] ??= []).push("Invalid value");
    throw new ValidationError(errors);
  }
  const p = parsed.data;
  if ((p.from && Number.isNaN(p.from.getTime())) || (p.to && Number.isNaN(p.to.getTime()))) {
    throw new ValidationError({ date: ["Invalid date"] });
  }
  const pageSize = Math.min(Math.max(p.pageSize, 1), AUDIT_MAX_PAGE_SIZE);
  const page = Math.min(Math.max(p.page, 1), 1_000_000);
  const { rows, total } = await withTenant(
    ctx.tenantId,
    (tx) =>
      pageAuditLogs(tx, {
        action: p.action || undefined,
        from: p.from,
        to: p.to,
        onlyActorUserId: scope === "all" ? undefined : ctx.userId,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }),
    db,
  );
  return {
    total,
    rows: rows.map((r) => ({
      id: r.id,
      at: r.at,
      actorName: r.actorName,
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      before: summarize(r.before),
      after: summarize(r.after),
    })),
  };
}
