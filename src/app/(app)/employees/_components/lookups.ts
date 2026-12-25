import "server-only";
import type { RequestContext } from "@/modules/core";
import { listBranches } from "@/modules/core";
import { listDepartments, listDesignations, listEmployees } from "@/modules/hrm";

/** Runs `fn` only when the caller holds `code`; otherwise returns the empty fallback (pickers just hide). */
async function whenPermitted<T>(ctx: RequestContext, code: string, empty: T, fn: () => Promise<T>): Promise<T> {
  return ctx.permissions.has(code) ? fn() : empty;
}

/** Department / designation / branch pickers, tolerant of callers without those read permissions. */
export async function loadPickers(ctx: RequestContext) {
  const [departments, designations, branches] = await Promise.all([
    whenPermitted(ctx, "hrm.department.read", [], async () =>
      (await listDepartments(ctx)).map((d) => ({ id: d.id, name: d.name })),
    ),
    whenPermitted(ctx, "hrm.designation.read", [], async () =>
      (await listDesignations(ctx)).map((d) => ({ id: d.id, title: d.title })),
    ),
    whenPermitted(ctx, "core.dashboard.read", [], async () =>
      (await listBranches(ctx)).map((b) => ({ id: b.id, name: b.name })),
    ),
  ]);
  return { departments, designations, branches };
}

/** Active employees (within the caller's scope, first 100) as manager choices. */
export async function loadManagerOptions(ctx: RequestContext) {
  const { rows } = await listEmployees(ctx, { status: "active", pageSize: 100 });
  return rows.map((e) => ({ id: e.id, label: `${e.fullName} (${e.employeeNo})` }));
}
