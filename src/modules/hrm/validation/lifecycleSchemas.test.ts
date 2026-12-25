import { describe, expect, it } from "vitest";
import { ValidationError } from "@/lib/errors";
import { CHECKLIST_TEMPLATES, completeCaseSchema, newChecklist, parseOrThrow, startCaseSchema } from "./lifecycleSchemas";

describe("lifecycle schemas", () => {
  it("has the specified checklist keys", () => {
    expect(CHECKLIST_TEMPLATES.onboarding.map((i) => i.key)).toEqual([
      "contract_signed", "documents_collected", "bank_details", "equipment", "orientation",
    ]);
    expect(CHECKLIST_TEMPLATES.resignation.map((i) => i.key)).toEqual([
      "letter_received", "handover", "equipment_returned", "final_settlement_reviewed",
    ]);
    expect(CHECKLIST_TEMPLATES.termination.map((i) => i.key)).toEqual([
      "notice_served", "equipment_returned", "final_settlement_reviewed",
    ]);
  });
  it("copies items as not done", () => {
    expect(newChecklist("termination")[0]).toMatchObject({ key: "notice_served", done: false, doneAt: null, doneBy: null });
  });
  it("requires a last working day for exits only", () => {
    expect(parseOrThrow(startCaseSchema, { type: "onboarding" })).toEqual({ type: "onboarding" });
    expect(() => parseOrThrow(startCaseSchema, { type: "resignation" })).toThrow(ValidationError);
    expect(parseOrThrow(startCaseSchema, { type: "resignation", lastWorkingDay: "2026-03-01", reason: "" })).toMatchObject({
      lastWorkingDay: "2026-03-01",
    });
  });
  it("rejects a last working day before the notice date and unknown types/keys", () => {
    expect(() => parseOrThrow(startCaseSchema, { type: "termination", noticeDate: "2026-03-05", lastWorkingDay: "2026-03-01" })).toThrow();
    expect(() => parseOrThrow(startCaseSchema, { type: "probation" })).toThrow();
    expect(() => parseOrThrow(startCaseSchema, { type: "onboarding", x: 1 })).toThrow();
  });
  it("validates exitStatus", () => {
    expect(parseOrThrow(completeCaseSchema, { exitStatus: "retired" }).exitStatus).toBe("retired");
    expect(() => parseOrThrow(completeCaseSchema, { exitStatus: "terminated" })).toThrow(ValidationError);
  });
});
