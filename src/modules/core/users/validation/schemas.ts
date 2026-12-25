import { z } from "zod";
import { ValidationError } from "@/lib/errors";
import { emailSchema, fieldValidationError, parseOrThrow, passwordInput } from "../../auth/validation";
import { allPermissions } from "../../authz/catalog";
import type { Scope } from "../../tenancy/context";

export { parseOrThrow };

const scopes = ["own", "department", "branch", "all"] as const satisfies readonly Scope[];

export const MAX_ROLE_IDS = 50;
export const MAX_PAGE_SIZE = 100;

const roleIds = z
  .array(z.uuid("Unknown role"))
  .min(1, "Choose at least one role")
  .max(MAX_ROLE_IDS, `At most ${MAX_ROLE_IDS} roles`);

export const inviteSchema = z.strictObject({
  email: emailSchema,
  roleIds,
  employeeId: z.uuid().optional(),
});

export const memberRolesSchema = z.strictObject({ roleIds });

export const acceptSchema = z.strictObject({
  name: z.string().trim().min(1, "Enter your name").max(120, "Name is too long").optional(),
  password: passwordInput.optional(),
});

export const roleNameSchema = z
  .string()
  .trim()
  .min(2, "Role name must be 2-60 characters")
  .max(60, "Role name must be 2-60 characters");

const grantSchema = z.strictObject({
  code: z.string().max(100),
  scope: z.enum(scopes, { error: "Scope must be one of own, department, branch, all" }),
});
export const grantsSchema = z.array(grantSchema).max(allPermissions.length * 2, "Too many permissions");
export const createRoleSchema = z.strictObject({ name: roleNameSchema, permissions: grantsSchema });

export const listMembersSchema = z.object({
  page: z.number().int().catch(1),
  pageSize: z.number().int().catch(25),
  search: z.string().max(200).optional(),
});

export type Grant = z.infer<typeof grantSchema>;

const catalog = new Map(allPermissions.map((p) => [p.code, p]));

/** Checks codes against the catalog, scope against `supportsScope`, and rejects duplicates. */
export function validateGrants(grants: readonly Grant[], field = "permissions"): void {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const g of grants) {
    const def = catalog.get(g.code);
    if (!def) errors.push(`Unknown permission: ${g.code}`);
    else if (!def.supportsScope && g.scope !== "all") {
      errors.push(`Permission ${g.code} does not support scope ${g.scope}; use all`);
    }
    if (seen.has(g.code)) errors.push(`Duplicate permission: ${g.code}`);
    seen.add(g.code);
  }
  if (errors.length) throw new ValidationError({ [field]: errors });
}

export { fieldValidationError };
