import { describe, expect, it } from "vitest";
import { ForbiddenError, UnauthenticatedError } from "@/lib/errors";
import { classifyContextFailure, postAuthDestination } from "./landingRules";

describe("postAuthDestination", () => {
  it("sends users without a workspace to onboarding", () => {
    expect(postAuthDestination({ activeTenantId: null, workspaces: [] })).toBe("/onboarding");
  });
  it("sends multi-workspace users without an active one to the chooser", () => {
    const w = [{ tenantId: "a" }, { tenantId: "b" }];
    expect(postAuthDestination({ activeTenantId: null, workspaces: w })).toBe("/select-workspace");
  });
  it("otherwise goes to the dashboard (which re-validates)", () => {
    expect(postAuthDestination({ activeTenantId: "a", workspaces: [{ tenantId: "a" }] })).toBe("/dashboard");
    expect(postAuthDestination({ activeTenantId: null, workspaces: [{ tenantId: "a" }] })).toBe("/dashboard");
  });
});

describe("classifyContextFailure", () => {
  it("maps core errors to landing states", () => {
    expect(classifyContextFailure(new UnauthenticatedError())).toBe("unauthenticated");
    expect(classifyContextFailure(new ForbiddenError("TENANT_INACTIVE"))).toBe("inactive");
    expect(classifyContextFailure(new ForbiddenError("SUBSCRIPTION_INACTIVE"))).toBe("inactive");
    expect(classifyContextFailure(new ForbiddenError("NO_ACTIVE_TENANT"))).toBe("no-tenant");
    expect(classifyContextFailure(new ForbiddenError("NO_MEMBERSHIP"))).toBe("no-tenant");
  });
  it("returns null for anything else", () => {
    expect(classifyContextFailure(new ForbiddenError("other"))).toBeNull();
    expect(classifyContextFailure(new Error("boom"))).toBeNull();
  });
});
