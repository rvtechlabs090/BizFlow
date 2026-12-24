import { describe, expect, it } from "vitest";
import { PgDialect, pgTable, uuid } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import type { RequestContext, Scope } from "../tenancy/context";
import { widestScope } from "./scope";
import { effectiveModules } from "./permissions";
import { scopeFilterFor } from "./repo/scopeFilter";

const scopes: Scope[] = ["own", "department", "branch", "all"];
const t = pgTable("rows", {
  employeeId: uuid("employee_id"),
  departmentId: uuid("department_id"),
  branchId: uuid("branch_id"),
});
const cols = {
  employeeId: t.employeeId,
  departmentId: t.departmentId,
  branchId: t.branchId,
};
const render = (q: SQL | undefined) =>
  q ? new PgDialect().sqlToQuery(q) : undefined;

const ctx = (scope: Scope | undefined, over: Partial<RequestContext> = {}): RequestContext => ({
  userId: "u",
  tenantId: "t",
  membershipId: "m",
  employeeId: "emp-1",
  permissions: new Map(scope ? [["x.y.z", scope]] : []),
  enabledModules: new Set(["core"]),
  actingAsSupport: false,
  requestId: "r",
  ip: "1.1.1.1",
  departmentIds: ["d1", "d2"],
  branchIds: ["b1"],
  ...over,
});

describe("widestScope", () => {
  it.each(
    scopes.flatMap((a, i) =>
      scopes.map((b, j) => [a, b, scopes[Math.max(i, j)]] as const),
    ),
  )("widestScope(%s,%s) = %s", (a, b, want) => {
    expect(widestScope(a, b)).toBe(want);
  });
});

describe("scopeFilterFor", () => {
  it("all -> no filter", () => {
    expect(scopeFilterFor(ctx("all"), "x.y.z", cols)).toBeUndefined();
  });
  it("own -> employee_id = ctx.employeeId", () => {
    const q = render(scopeFilterFor(ctx("own"), "x.y.z", cols))!;
    expect(q.sql).toContain('"employee_id" = $1');
    expect(q.params).toEqual(["emp-1"]);
  });
  it("own with undefined employeeId matches nothing", () => {
    const q = render(scopeFilterFor(ctx("own", { employeeId: undefined }), "x.y.z", cols))!;
    expect(q.sql).toBe("false");
  });
  it("department -> department_id in ctx.departmentIds", () => {
    const q = render(scopeFilterFor(ctx("department"), "x.y.z", cols))!;
    expect(q.sql).toContain('"department_id" in ($1, $2)');
    expect(q.params).toEqual(["d1", "d2"]);
  });
  it("department with no departmentIds matches nothing", () => {
    expect(render(scopeFilterFor(ctx("department", { departmentIds: [] }), "x.y.z", cols))!.sql).toBe("false");
    expect(render(scopeFilterFor(ctx("department", { departmentIds: undefined }), "x.y.z", cols))!.sql).toBe("false");
  });
  it("branch -> branch_id in ctx.branchIds; empty matches nothing", () => {
    const q = render(scopeFilterFor(ctx("branch"), "x.y.z", cols))!;
    expect(q.sql).toContain('"branch_id" in ($1)');
    expect(render(scopeFilterFor(ctx("branch", { branchIds: undefined }), "x.y.z", cols))!.sql).toBe("false");
  });
  it("missing column for the scope matches nothing", () => {
    expect(render(scopeFilterFor(ctx("own"), "x.y.z", {}))!.sql).toBe("false");
  });
  it("permission not held matches nothing", () => {
    expect(render(scopeFilterFor(ctx(undefined), "x.y.z", cols))!.sql).toBe("false");
  });
});

describe("effectiveModules", () => {
  const deps = new Map<string, string[]>([
    ["core", []],
    ["hrm", ["core"]],
    ["payroll", ["hrm"]],
    ["loop_a", ["loop_b"]],
    ["loop_b", ["loop_a"]],
    ["orphan", ["ghost"]],
  ]);
  it("always includes core", () => {
    expect([...effectiveModules([], deps)]).toEqual(["core"]);
  });
  it("drops modules whose dependency is missing, transitively", () => {
    expect([...effectiveModules(["hrm", "payroll"], deps)].sort()).toEqual(["core", "hrm", "payroll"]);
    expect([...effectiveModules(["payroll"], deps)]).toEqual(["core"]);
  });
  it("a dependency cycle terminates and yields neither module unless both are enabled", () => {
    expect([...effectiveModules(["loop_a"], deps)]).toEqual(["core"]);
    expect([...effectiveModules(["loop_a", "loop_b"], deps)].sort()).toEqual(["core", "loop_a", "loop_b"]);
  });
  it("an unknown dependency makes the module not enabled", () => {
    expect([...effectiveModules(["orphan"], deps)]).toEqual(["core"]);
  });
});
