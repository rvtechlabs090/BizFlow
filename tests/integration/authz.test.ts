import { describe, expect, it } from "vitest";
import { ForbiddenError } from "@/lib/errors";
import type { RequestContext } from "@/modules/core/tenancy/context";
import { assertModule, assertPermission } from "@/modules/core/authz/assert";

const ctx: RequestContext = {
  userId: "u",
  tenantId: "t",
  membershipId: "m",
  permissions: new Map([
    ["core.user.read", "branch"],
    ["core.dashboard.read", "all"],
  ]),
  enabledModules: new Set(["core", "hrm"]),
  actingAsSupport: false,
  requestId: "r",
  ip: "1.1.1.1",
};
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ForbiddenError);
    return (e as ForbiddenError).code;
  }
  throw new Error("did not throw");
};

describe("assertPermission", () => {
  it("returns the effective scope", () => {
    expect(assertPermission(ctx, "core.user.read")).toBe("branch");
    expect(assertPermission(ctx, "core.dashboard.read")).toBe("all");
  });
  it("throws PERMISSION_DENIED when not held", () => {
    expect(code(() => assertPermission(ctx, "core.role.manage"))).toBe("PERMISSION_DENIED");
  });
});

describe("assertModule", () => {
  it("passes for enabled modules", () => {
    expect(() => assertModule(ctx, "hrm")).not.toThrow();
  });
  it("throws MODULE_DISABLED when payroll is not enabled", () => {
    expect(code(() => assertModule(ctx, "payroll"))).toBe("MODULE_DISABLED");
  });
});
