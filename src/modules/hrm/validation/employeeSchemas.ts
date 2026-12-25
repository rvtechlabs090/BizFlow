import { z } from "zod";
import { ValidationError } from "@/lib/errors";
import { normalizeEmail } from "@/modules/core";

// Mirrors db/schema/people.ts (validation may not import table modules; the DB CHECKs are the backstop).
const employeeStatuses = ["active", "on_notice", "resigned", "terminated", "retired"] as const;
const employmentTypes = ["permanent", "contract", "probation", "intern", "casual"] as const;
const genders = ["male", "female", "other"] as const;
const maritalStatuses = ["single", "married", "divorced", "widowed"] as const;

const PHONE = /^\+?[0-9][0-9 ()-]{5,19}$/;
const NIC_OLD = /^\d{9}[VX]$/;
const NIC_NEW = /^\d{12}$/;
const EMPLOYEE_NO = /^[A-Za-z0-9._/-]{1,30}$/;

/** A real calendar date as `YYYY-MM-DD` (no timezone conversion). */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD")
  .refine((s) => {
    const [y, m, d] = s.split("-").map(Number) as [number, number, number];
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }, "Enter a real date");

const name = (label: string) =>
  z.string().trim().min(1, `${label} is required`).max(80, `${label} must be at most 80 characters`);
const text = (max: number) => z.string().trim().min(1).max(max);
const uuid = z.uuid();
const email = z
  .string()
  .transform(normalizeEmail)
  .pipe(z.email("Enter a valid email address").max(254, "Email is too long"));
const phone = z.string().trim().regex(PHONE, "Enter a valid phone number");
const nic = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .refine((s) => NIC_OLD.test(s) || NIC_NEW.test(s), "Enter a valid NIC (9 digits + V/X, or 12 digits)");

/** Forms send "" for blank optional inputs: treat it as null (cleared). */
const blankToNull = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === "" ? null : v), schema);
/** Query strings arrive as text. */
const numeric = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() !== "" ? Number(v) : v), schema);
const blankToUndefined = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === "" ? undefined : v), schema);

/** Fields editable after creation (and settable at creation). Nullable = may be cleared. */
const editable = {
  firstName: name("First name"),
  lastName: name("Last name"),
  email: blankToNull(email.nullable()),
  phone: blankToNull(phone.nullable()),
  address: blankToNull(text(500).nullable()),
  gender: blankToNull(z.enum(genders).nullable()),
  maritalStatus: blankToNull(z.enum(maritalStatuses).nullable()),
  departmentId: blankToNull(uuid.nullable()),
  designationId: blankToNull(uuid.nullable()),
  branchId: blankToNull(uuid.nullable()),
  managerEmployeeId: blankToNull(uuid.nullable()),
  employmentType: z.enum(employmentTypes),
  joinedOn: isoDate,
  probationEndsOn: blankToNull(isoDate.nullable()),
  nic: blankToNull(nic.nullable()),
  dob: blankToNull(isoDate.nullable()),
  bankName: blankToNull(text(120).nullable()),
  bankBranch: blankToNull(text(120).nullable()),
  bankAccountNo: blankToNull(text(40).nullable()),
};

/** Columns only `hrm.employee.sensitive.read` holders may set. */
export const SENSITIVE_INPUT_KEYS = ["nic", "dob", "bankName", "bankBranch", "bankAccountNo"] as const;

const { firstName, lastName, employmentType, joinedOn, ...optionalEditable } = editable;
/** `joinedOn` is immutable after creation. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { joinedOn: _joinedOn, ...updatable } = editable;

export const employeeCreateSchema = z.strictObject({
  employeeNo: blankToUndefined(z.string().trim().regex(EMPLOYEE_NO, "1-30 characters: letters, digits and . _ / -").optional()),
  firstName,
  lastName,
  employmentType,
  joinedOn,
  ...Object.fromEntries(Object.entries(optionalEditable).map(([k, v]) => [k, v.optional()])) as {
    [K in keyof typeof optionalEditable]: z.ZodOptional<(typeof optionalEditable)[K]>;
  },
});

export const employeeUpdateSchema = z
  .strictObject(updatable)
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

export const emergencyContactSchema = z.strictObject({
  name: name("Name"),
  relationship: z.string().trim().min(1, "Relationship is required").max(60),
  phone,
});

export const employeeQuerySchema = z.strictObject({
  search: blankToUndefined(z.string().trim().max(100).optional()),
  departmentId: blankToUndefined(uuid.optional()),
  designationId: blankToUndefined(uuid.optional()),
  branchId: blankToUndefined(uuid.optional()),
  status: blankToUndefined(z.enum(employeeStatuses).optional()),
  page: numeric(z.number().int().min(1)).optional(),
  pageSize: numeric(z.number().int().min(1)).optional(),
});

export type EmployeeCreateInput = z.infer<typeof employeeCreateSchema>;
export type EmployeeUpdateInput = z.infer<typeof employeeUpdateSchema>;
export type EmergencyContactInput = z.infer<typeof emergencyContactSchema>;
export type EmployeeQuery = z.infer<typeof employeeQuerySchema>;

/** Parses `input` or throws ValidationError with one message per field (unknown keys keyed by name). */
export function parseOrThrow<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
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
