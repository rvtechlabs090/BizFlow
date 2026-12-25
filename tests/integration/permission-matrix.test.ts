import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { ForbiddenError } from "@/lib/errors";
import { allPermissions, assertPermission, roleTemplates, seedCatalogs } from "@/modules/core";
import { membershipRoles, memberships, roles, users } from "@/modules/core/db/schema";
import type { RequestContext, Scope } from "@/modules/core";
import { asTenant, createTestDatabase, type TestDatabase } from "./helpers/db";
import { ctxFor, provisionWithOwner } from "./helpers/ctx";

// Hand-written golden data, deliberately NOT derived from roleTemplates/catalog code.
const GOLDEN_CODES = [
  "core.tenant.read",
  "core.tenant.manage",
  "core.module.manage",
  "core.user.read",
  "core.user.invite",
  "core.user.manage",
  "core.role.manage",
  "core.branch.manage",
  "core.audit.read",
  "core.dashboard.read",
  "hrm.department.read",
  "hrm.department.manage",
  "hrm.designation.read",
  "hrm.designation.manage",
  "hrm.employee.read",
  "hrm.employee.create",
  "hrm.employee.update",
  "hrm.employee.sensitive.read",
  "hrm.employee.import",
  "hrm.document.read",
  "hrm.document.manage",
  "hrm.lifecycle.read",
  "hrm.lifecycle.manage",
  "hrm.leave.apply",
  "hrm.leave.read",
  "hrm.leave.approve",
  "hrm.leave.manage",
  "hrm.leave.type.manage",
  "hrm.holiday.read",
  "hrm.holiday.manage",
  "hrm.report.read",
];
const CORE_CODES = GOLDEN_CODES.filter((c) => c.startsWith("core."));
const HRM_CODES = GOLDEN_CODES.filter((c) => c.startsWith("hrm."));
const SCOPED_HRM = ["hrm.employee.read", "hrm.employee.update", "hrm.document.read", "hrm.document.manage", "hrm.lifecycle.read", "hrm.lifecycle.manage", "hrm.leave.read", "hrm.leave.approve", "hrm.leave.manage", "hrm.report.read"];

// Phase 2A golden HRM grants per role (code -> scope); everything else denied. Hand-written.
const GOLDEN_HRM: Record<string, Record<string, Scope>> = {
  hr_manager: Object.fromEntries(HRM_CODES.map((c) => [c, "all" as Scope])),
  hr_officer: Object.fromEntries(
    [
      "hrm.employee.read",
      "hrm.employee.create",
      "hrm.employee.update",
      "hrm.employee.sensitive.read",
      "hrm.document.read",
      "hrm.document.manage",
      "hrm.lifecycle.read",
      "hrm.lifecycle.manage",
      "hrm.department.read",
      "hrm.designation.read",
      "hrm.leave.apply",
      "hrm.leave.read",
      "hrm.holiday.read",
      "hrm.report.read",
    ].map((c) => [c, "all" as Scope]),
  ),
  department_manager: {
    "hrm.employee.read": "department",
    "hrm.department.read": "all",
    "hrm.designation.read": "all",
    "hrm.leave.apply": "all",
    "hrm.leave.read": "department",
    "hrm.leave.approve": "department",
    "hrm.holiday.read": "all",
    "hrm.report.read": "department",
  },
  employee: {
    "hrm.employee.read": "own",
    "hrm.document.read": "own",
    "hrm.department.read": "all",
    "hrm.designation.read": "all",
    "hrm.leave.apply": "all",
    "hrm.leave.read": "own",
    "hrm.holiday.read": "all",
  },
  payroll_manager: {
    "hrm.employee.read": "all",
    "hrm.employee.sensitive.read": "all",
    "hrm.holiday.read": "all",
    "hrm.leave.read": "all",
    "hrm.report.read": "all",
  },
  payroll_officer: {
    "hrm.employee.read": "all",
    "hrm.holiday.read": "all",
    "hrm.leave.read": "all",
    "hrm.report.read": "all",
  },
};
const GOLDEN_TEMPLATE_KEYS = [
  "owner",
  "business_admin",
  "hr_manager",
  "hr_officer",
  "payroll_manager",
  "payroll_officer",
  "sales_manager",
  "sales_rep",
  "department_manager",
  "employee",
  "external_accountant",
];

type Outcome = Scope | "denied";
function outcome(ctx: RequestContext, code: string): Outcome {
  try {
    return assertPermission(ctx, code);
  } catch (err) {
    if (err instanceof ForbiddenError && err.code === "PERMISSION_DENIED") return "denied";
    throw err;
  }
}

describe("permission matrix: roleTemplates x catalog", () => {
  let t: TestDatabase;
  let tenantId: string;
  const ctxs = new Map<string, RequestContext>();

  const memberWithRole = async (roleKey: string): Promise<RequestContext> => {
    const userId = newId();
    await t.migratorDb.insert(users).values({ id: userId, email: `${roleKey}-${userId}@x.test`, name: roleKey });
    await asTenant(t.migratorDb, tenantId, async (tx) => {
      const [role] = await tx.select().from(roles).where(and(eq(roles.tenantId, tenantId), eq(roles.key, roleKey)));
      const membershipId = newId();
      await tx.insert(memberships).values({ id: membershipId, tenantId, userId, status: "active" });
      await tx.insert(membershipRoles).values({ tenantId, membershipId, roleId: role!.id });
    });
    return ctxFor(t, userId, tenantId);
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    await seedCatalogs(t.migratorDb);
    tenantId = (await provisionWithOwner(t, "Matrix Co")).tenantId;
    for (const key of GOLDEN_TEMPLATE_KEYS) ctxs.set(key, await memberWithRole(key));
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("the templates and the catalog are exactly the golden sets (a new role or permission must be added here deliberately)", () => {
    expect(roleTemplates.map((r) => r.key)).toEqual(GOLDEN_TEMPLATE_KEYS);
    expect(allPermissions.map((p) => p.code)).toEqual(GOLDEN_CODES);
  });

  it("every template x every catalog permission: assertPermission equals the template (allowed scope and denial)", () => {
    expect(roleTemplates.length).toBeGreaterThan(0);
    for (const tpl of roleTemplates) {
      const ctx = ctxs.get(tpl.key)!;
      const granted = new Map(tpl.permissions.map((g) => [g.code, g.scope]));
      for (const p of allPermissions) {
        const expected = granted.get(p.code) ?? "denied";
        expect(outcome(ctx, p.code), `${tpl.key} x ${p.code}`).toBe(expected);
      }
      // nothing in the template is outside the catalog
      for (const g of tpl.permissions) {
        expect(allPermissions.some((p) => p.code === g.code), `${tpl.key} grants unknown ${g.code}`).toBe(true);
      }
    }
  });

  it("unknown permission codes are denied for every role", () => {
    for (const ctx of ctxs.values()) {
      expect(outcome(ctx, "core.nothing.here")).toBe("denied");
      expect(outcome(ctx, "")).toBe("denied");
    }
  });

  it("golden rows: owner", () => {
    const ctx = ctxs.get("owner")!;
    for (const code of GOLDEN_CODES) expect(outcome(ctx, code), code).toBe("all");
  });

  it("golden rows: business_admin has everything except core.tenant.manage", () => {
    const ctx = ctxs.get("business_admin")!;
    for (const code of GOLDEN_CODES) {
      expect(outcome(ctx, code), code).toBe(code === "core.tenant.manage" ? "denied" : "all");
    }
  });

  it("only the scoped hrm permissions support scope", () => {
    const scoped = allPermissions.filter((p) => p.moduleCode === "hrm" && p.supportsScope).map((p) => p.code);
    expect(scoped.sort()).toEqual([...SCOPED_HRM].sort());
  });

  it("golden rows: every non-owner/admin role holds the dashboard plus exactly its golden hrm grants", () => {
    for (const key of GOLDEN_TEMPLATE_KEYS.filter((k) => k !== "owner" && k !== "business_admin")) {
      const ctx = ctxs.get(key)!;
      for (const code of CORE_CODES) {
        expect(outcome(ctx, code), `${key} x ${code}`).toBe(code === "core.dashboard.read" ? "all" : "denied");
      }
      for (const code of HRM_CODES) {
        expect(outcome(ctx, code), `${key} x ${code}`).toBe(GOLDEN_HRM[key]?.[code] ?? "denied");
      }
    }
  });
});
