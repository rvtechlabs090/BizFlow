import { z } from "zod";
import { ValidationError } from "@/lib/errors";

const nullableUuid = z.uuid("Choose a valid option").nullable();

const departmentFields = {
  name: z.string().trim().min(2, "Name must be 2-100 characters").max(100, "Name must be 2-100 characters"),
  code: z
    .string()
    .trim()
    .min(1, "Code must be 1-20 characters")
    .max(20, "Code must be 1-20 characters")
    .regex(/^[A-Z0-9_-]+$/, "Code may use capital letters, digits, - and _")
    .nullable(),
  parentId: nullableUuid,
  headEmployeeId: nullableUuid,
  branchId: nullableUuid,
};

export const departmentCreateSchema = z.strictObject({
  name: departmentFields.name,
  code: departmentFields.code.optional(),
  parentId: departmentFields.parentId.optional(),
  headEmployeeId: departmentFields.headEmployeeId.optional(),
  branchId: departmentFields.branchId.optional(),
});

/** Strict: unknown keys are rejected. At least one field must be present. */
export const departmentPatchSchema = z
  .strictObject(departmentFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

const designationFields = {
  title: z.string().trim().min(2, "Title must be 2-100 characters").max(100, "Title must be 2-100 characters"),
  level: z.number().int("Level must be a whole number").min(0, "Level must be 0-99").max(99, "Level must be 0-99").nullable(),
  reportsToDesignationId: nullableUuid,
};

export const designationCreateSchema = z.strictObject({
  title: designationFields.title,
  level: designationFields.level.optional(),
  reportsToDesignationId: designationFields.reportsToDesignationId.optional(),
});

export const designationPatchSchema = z
  .strictObject(designationFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

export type DepartmentCreateInput = z.infer<typeof departmentCreateSchema>;
export type DepartmentPatch = z.infer<typeof departmentPatchSchema>;
export type DesignationCreateInput = z.infer<typeof designationCreateSchema>;
export type DesignationPatch = z.infer<typeof designationPatchSchema>;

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
