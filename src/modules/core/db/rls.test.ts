import { describe, expect, it } from "vitest";
import { enableTenantRls, rlsTables } from "./rls";

const EXPR =
  "tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid";

describe("enableTenantRls", () => {
  it("emits enable, force and the tenant_isolation policy with the standard expression", () => {
    const out = enableTenantRls("branches");
    expect(out).toContain('ALTER TABLE "branches" ENABLE ROW LEVEL SECURITY;');
    expect(out).toContain('ALTER TABLE "branches" FORCE ROW LEVEL SECURITY;');
    expect(out).toContain(
      `CREATE POLICY tenant_isolation ON "branches" USING (${EXPR}) WITH CHECK (${EXPR});`,
    );
  });

  it("separates statements with drizzle statement breakpoints", () => {
    expect(
      enableTenantRls("roles").split("--> statement-breakpoint"),
    ).toHaveLength(3);
  });

  it.each(['x"; drop table users; --', "Roles", "1abc", ""])(
    "rejects unsafe identifier %j",
    (name) => {
      expect(() => enableTenantRls(name)).toThrow(/invalid table name/);
    },
  );
});

describe("rlsTables", () => {
  it("has no duplicates and every name is a valid identifier", () => {
    expect(new Set(rlsTables).size).toBe(rlsTables.length);
    for (const t of rlsTables) expect(() => enableTenantRls(t)).not.toThrow();
  });
});
