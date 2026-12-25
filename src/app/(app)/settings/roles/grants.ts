import type { PermissionDef } from "@/modules/core";

export const SCOPE_OPTIONS = ["own", "department", "branch", "all"] as const;
type Scope = (typeof SCOPE_OPTIONS)[number];

/**
 * Builds the grant list from the permission-matrix form. Only codes of the given catalog are read
 * (a forged field for an unknown code is ignored); a permission without scope support is always
 * `all`; an unknown/missing scope falls back to the narrowest `own` for scoped permissions.
 */
export function grantsFromForm(
  fd: FormData,
  catalog: readonly Pick<PermissionDef, "code" | "supportsScope">[],
): { code: string; scope: Scope }[] {
  const out: { code: string; scope: Scope }[] = [];
  for (const p of catalog) {
    if (fd.get(`perm:${p.code}`) === null) continue;
    if (!p.supportsScope) {
      out.push({ code: p.code, scope: "all" });
      continue;
    }
    const raw = fd.get(`scope:${p.code}`);
    const scope = SCOPE_OPTIONS.find((s) => s === raw) ?? "own";
    out.push({ code: p.code, scope });
  }
  return out;
}
