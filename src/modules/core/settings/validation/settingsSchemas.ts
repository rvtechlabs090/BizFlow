import { z } from "zod";
import { ValidationError } from "@/lib/errors";

const PHONE = /^\+?[0-9][0-9 ()-]{5,19}$/;

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const optText = (max: number) => z.string().trim().max(max).nullable();
const phone = z.string().trim().regex(PHONE, "Enter a valid phone number");

/** Partial tenant-profile update. Strict: unknown keys are rejected, never silently dropped. */
export const tenantProfilePatchSchema = z
  .strictObject({
    /** Business (trading) name; also stored as tenants.name. */
    name: z
      .string()
      .trim()
      .min(2, "Name must be 2-120 characters")
      .max(120, "Name must be 2-120 characters"),
    legalName: z
      .string()
      .trim()
      .min(2, "Legal name must be 2-120 characters")
      .max(120, "Legal name must be 2-120 characters"),
    brn: optText(50),
    address: optText(500),
    phone: phone.nullable(),
    epfRegNo: optText(50),
    etfRegNo: optText(50),
    taxRef: optText(50),
    fiscalYearStart: z
      .number()
      .int()
      .min(1, "Month must be 1-12")
      .max(12, "Month must be 1-12"),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/, "Use a 2-letter ISO country code, e.g. LK"),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/, "Use a 3-letter ISO currency code, e.g. LKR"),
    timezone: z.string().refine(isValidTimeZone, "Unknown time zone"),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

export const branchCreateSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(2, "Name must be 2-120 characters")
    .max(120, "Name must be 2-120 characters"),
  address: optText(500).optional(),
  isHeadOffice: z.boolean().optional(),
});

export const branchPatchSchema = branchCreateSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

export type TenantProfilePatch = z.infer<typeof tenantProfilePatchSchema>;
export type BranchCreateInput = z.infer<typeof branchCreateSchema>;
export type BranchPatch = z.infer<typeof branchPatchSchema>;

/** Parses `input` or throws ValidationError with one message per field (unknown keys keyed by name). */
export function parseOrThrow<S extends z.ZodType>(
  schema: S,
  input: unknown,
): z.infer<S> {
  const r = schema.safeParse(input);
  if (r.success) return r.data;
  const out: Record<string, string[]> = {};
  for (const issue of r.error.issues) {
    const key = issue.path.join(".") || "_";
    if (issue.code === "unrecognized_keys") {
      for (const k of issue.keys) (out[k] ??= []).push("Unknown field");
      continue;
    }
    (out[key] ??= []).push(issue.message);
  }
  throw new ValidationError(out);
}
