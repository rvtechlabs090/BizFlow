import { z } from "zod";
// Mirror db/schema/{leave,people}.ts (validation may not import table modules; the DB CHECKs are the backstop).
const accrualMethods = ["annual", "prorated"] as const;
const employmentTypes = ["permanent", "contract", "probation", "intern", "casual"] as const;

export { parseOrThrow } from "./orgSchemas";

/** Day counts are whole or half days, 0 to 365. */
const halfDays = (label: string) =>
  z
    .number(`${label} must be a number`)
    .min(0, `${label} must be 0-365`)
    .max(365, `${label} must be 0-365`)
    .refine((n) => Number.isInteger(n * 2), `${label} must be in steps of 0.5`);

const typeFields = {
  name: z.string().trim().min(1, "Name must be 1-60 characters").max(60, "Name must be 1-60 characters"),
  paid: z.boolean(),
  accrualMethod: z.enum(accrualMethods, "Choose annual or prorated"),
  annualDays: halfDays("Annual days"),
  carryForwardMax: halfDays("Carry-forward maximum"),
  requiresDocumentAfterDays: z
    .number("Enter a whole number of days")
    .int("Enter a whole number of days")
    .min(0, "Must be 0-365")
    .max(365, "Must be 0-365")
    .nullable(),
  halfDayAllowed: z.boolean(),
  allowNegative: z.boolean(),
  sortOrder: z.number("Enter a whole number").int("Enter a whole number").min(0, "Must be 0-999").max(999, "Must be 0-999"),
};

/** The code is stored in capitals; the database keeps it unique case-insensitively. */
export const leaveTypeCode = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_]{1,20}$/, "Code must be 1-20 letters, digits or _")
  .transform((c) => c.toUpperCase());

export const leaveTypeCreateSchema = z.strictObject({
  name: typeFields.name,
  code: leaveTypeCode,
  paid: typeFields.paid.optional().default(true),
  accrualMethod: typeFields.accrualMethod.optional().default("annual"),
  annualDays: typeFields.annualDays.optional().default(0),
  carryForwardMax: typeFields.carryForwardMax.optional().default(0),
  requiresDocumentAfterDays: typeFields.requiresDocumentAfterDays.optional().default(null),
  halfDayAllowed: typeFields.halfDayAllowed.optional().default(false),
  allowNegative: typeFields.allowNegative.optional().default(false),
  sortOrder: typeFields.sortOrder.optional().default(0),
});

/** Strict: `code` is immutable and any unknown key is rejected. */
export const leaveTypePatchSchema = z
  .strictObject(typeFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

export const policyInputSchema = z.strictObject({
  employmentType: z.enum(employmentTypes, "Choose an employment type").nullable(),
  minTenureMonths: z
    .number("Enter a whole number of months")
    .int("Enter a whole number of months")
    .min(0, "Must be 0-600")
    .max(600, "Must be 0-600"),
  days: halfDays("Days"),
});

export const settingsSchema = z.strictObject({
  weeklyOffDays: z
    .array(z.number().int().min(1, "Days are 1 (Mon) to 7 (Sun)").max(7, "Days are 1 (Mon) to 7 (Sun)"), "Choose the weekly off days")
    .max(14, "Too many days")
    .transform((d) => [...new Set(d)].sort((a, b) => a - b))
    .refine((d) => d.length <= 6, "At least one day of the week must be a working day"),
});

export type LeaveTypeCreateInput = z.infer<typeof leaveTypeCreateSchema>;
export type LeaveTypePatch = z.infer<typeof leaveTypePatchSchema>;
export type PolicyInput = z.infer<typeof policyInputSchema>;
