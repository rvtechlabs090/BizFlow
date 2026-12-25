import { describe, expect, it } from "vitest";
import { missingGrants } from "./backfill";

describe("missingGrants", () => {
  const wanted = [
    { code: "hrm.employee.read", scope: "department" as const },
    { code: "hrm.department.read", scope: "all" as const },
  ];
  it("returns only codes the role lacks, with the template scope", () => {
    expect(missingGrants(["core.dashboard.read", "hrm.department.read"], wanted)).toEqual([
      { code: "hrm.employee.read", scope: "department" },
    ]);
  });
  it("treats a held code at any scope as held (never rewrites a tenant's choice)", () => {
    expect(missingGrants(["hrm.employee.read"], wanted)).toEqual([{ code: "hrm.department.read", scope: "all" }]);
  });
  it("is empty when everything is held, and complete for an empty role", () => {
    expect(missingGrants(wanted.map((w) => w.code), wanted)).toEqual([]);
    expect(missingGrants([], wanted)).toHaveLength(2);
  });
});
