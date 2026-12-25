import { z } from "zod";
import { isoDate, parseOrThrow } from "./employeeSchemas";

export { parseOrThrow };

export const caseTypeValues = ["onboarding", "resignation", "termination"] as const;
export type CaseType = (typeof caseTypeValues)[number];
export const exitStatusValues = ["resigned", "retired"] as const;

/** Checklist item definitions copied into `lifecycle_cases.checklist` when a case starts. */
export const CHECKLIST_TEMPLATES: Record<CaseType, readonly { key: string; label: string }[]> = {
  onboarding: [
    { key: "contract_signed", label: "Contract signed" },
    { key: "documents_collected", label: "Documents collected" },
    { key: "bank_details", label: "Bank details captured" },
    { key: "equipment", label: "Equipment issued" },
    { key: "orientation", label: "Orientation completed" },
  ],
  resignation: [
    { key: "letter_received", label: "Resignation letter received" },
    { key: "handover", label: "Handover completed" },
    { key: "equipment_returned", label: "Equipment returned" },
    { key: "final_settlement_reviewed", label: "Final settlement reviewed" },
  ],
  termination: [
    { key: "notice_served", label: "Notice served" },
    { key: "equipment_returned", label: "Equipment returned" },
    { key: "final_settlement_reviewed", label: "Final settlement reviewed" },
  ],
};

export type ChecklistItem = { key: string; label: string; done: boolean; doneAt: string | null; doneBy: string | null };

export const newChecklist = (type: CaseType): ChecklistItem[] =>
  CHECKLIST_TEMPLATES[type].map((i) => ({ ...i, done: false, doneAt: null, doneBy: null }));

const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

export const startCaseSchema = z
  .strictObject({
    type: z.enum(caseTypeValues),
    noticeDate: z.preprocess(blankToUndefined, isoDate.optional()),
    lastWorkingDay: z.preprocess(blankToUndefined, isoDate.optional()),
    reason: z.preprocess(blankToUndefined, z.string().trim().min(1).max(1000, "Reason must be at most 1000 characters").optional()),
  })
  .superRefine((d, ctx) => {
    if (d.type === "onboarding") return;
    if (!d.lastWorkingDay) ctx.addIssue({ code: "custom", path: ["lastWorkingDay"], message: "Last working day is required" });
    if (d.noticeDate && d.lastWorkingDay && d.lastWorkingDay < d.noticeDate) {
      ctx.addIssue({ code: "custom", path: ["lastWorkingDay"], message: "Last working day cannot be before the notice date" });
    }
  });
export type StartCaseInput = z.infer<typeof startCaseSchema>;

export const completeCaseSchema = z.strictObject({
  exitStatus: z.preprocess(blankToUndefined, z.enum(exitStatusValues, "Choose resigned or retired").optional()),
  note: z.preprocess(blankToUndefined, z.string().trim().min(1).max(1000, "Note must be at most 1000 characters").optional()),
});
export type CompleteCaseInput = z.infer<typeof completeCaseSchema>;

export const confirmProbationSchema = z.strictObject({ confirmedOn: isoDate });
export const checklistKeySchema = z.string().min(1).max(64);
