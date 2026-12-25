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

/** Fields editable after creation (and settable at creation). Nullable = may be cleared. */
const editable = {
  firstName: name("First name"),
  lastName: name("Last name"),
  email: email.nullable(),
  phone: phone.nullable(),
  address: text(500).nullable(),
  gender: z.enum(genders).nullable(),
  maritalStatus: z.enum(maritalStatuses).nullable(),
  departmentId: uuid.nullable(),
  designationId: uuid.nullable(),
  branchId: uuid.nullable(),
  managerEmployeeId: uuid.nullable(),
  employmentType: z.enum(employmentTypes),
  joinedOn: isoDate,
  probationEndsOn: isoDate.nullable(),
  nic: nic.nullable(),
  dob: isoDate.nullable(),
  bankName: text(120).nullable(),
  bankBranch: text(120).nullable(),
  bankAccountNo: text(40).nullable(),
};

/** Columns only `hrm.employee.sensitive.read` holders may set. */
export const SENSITIVE_INPUT_KEYS = ["nic", "dob", "bankName", "bankBranch", "bankAccountNo"] as const;

const { firstName, lastName, employmentType, joinedOn, ...optionalEditable } = editable;

export const employeeCreateSchema = z.strictObject({
  employeeNo: z.string().trim().regex(EMPLOYEE_NO, "1-30 characters: letters, digits and . _ / -").optional(),
  firstName,
  lastName,
  employmentType,
  joinedOn,
  ...Object.fromEntries(Object.entries(optionalEditable).map(([k, v]) => [k, v.optional()])) as {
    [K in keyof typeof optionalEditable]: z.ZodOptional<(typeof optionalEditable)[K]>;
  },
});

export const employeeUpdateSchema = z
  .strictObject(editable)
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

export const emergencyContactSchema = z.strictObject({
  name: name("Name"),
  relationship: z.string().trim().min(1, "Relationship is required").max(60),
  phone,
});

export const employeeQuerySchema = z.strictObject({
  search: z.string().trim().max(100).optional(),
  departmentId: uuid.optional(),
  designationId: uuid.optional(),
  branchId: uuid.optional(),
  status: z.enum(employeeStatuses).optional(),
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).optional(),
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
