import { and, asc, eq, sql } from "drizzle-orm";
import type { Tx } from "@/modules/core";
import { approvalSteps, employees } from "../db/schema";

export type ApprovalDecision = "submitted" | "approved" | "rejected" | "cancelled";

export type ApprovalStepRow = {
  id: string;
  stepNo: number;
  decision: ApprovalDecision;
  note: string | null;
  /** Null for system actions (event handlers); the column becomes nullable in Task 6. */
  actorUserId: string | null;
  actorEmployeeId: string | null;
  actorEmployeeName: string | null;
  decidedAt: Date;
};

/**
 * Appends the next step (step_no = last + 1) for a leave request. Callers hold the request's
 * `leave:<employeeId>` lock, so step numbers do not race.
 */
export async function appendLeaveStep(
  tx: Tx,
  v: { tenantId: string; requestId: string; actorUserId: string | null; actorEmployeeId: string | null; decision: ApprovalDecision; note: string | null },
): Promise<void> {
  const [r] = await tx
    .select({ n: sql<number>`coalesce(max(${approvalSteps.stepNo}), 0)::int` })
    .from(approvalSteps)
    .where(and(eq(approvalSteps.entityType, "leave_request"), eq(approvalSteps.entityId, v.requestId)));
  await tx.insert(approvalSteps).values({
    tenantId: v.tenantId,
    entityType: "leave_request",
    entityId: v.requestId,
    stepNo: (r?.n ?? 0) + 1,
    // The column is still NOT NULL until Task 6's migration; a null here fails loudly in the database.
    actorUserId: v.actorUserId as string,
    actorEmployeeId: v.actorEmployeeId,
    decision: v.decision,
    note: v.note,
  });
}

/** History of one leave request in order. */
export async function listLeaveSteps(tx: Tx, requestId: string): Promise<ApprovalStepRow[]> {
  return tx
    .select({
      id: approvalSteps.id,
      stepNo: approvalSteps.stepNo,
      decision: approvalSteps.decision,
      note: approvalSteps.note,
      actorUserId: approvalSteps.actorUserId,
      actorEmployeeId: approvalSteps.actorEmployeeId,
      actorEmployeeName: employees.fullName,
      decidedAt: approvalSteps.decidedAt,
    })
    .from(approvalSteps)
    .leftJoin(employees, eq(employees.id, approvalSteps.actorEmployeeId))
    .where(and(eq(approvalSteps.entityType, "leave_request"), eq(approvalSteps.entityId, requestId)))
    .orderBy(asc(approvalSteps.stepNo), asc(approvalSteps.id));
}
