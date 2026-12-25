import { describe, expect, it } from "vitest";
import { roleTemplates } from "../authz/roleTemplates";
import type { RequestContext, Scope } from "./context";
import { buildNavigation } from "./navigation";

function ctxWith(codes: string[]): RequestContext {
  return {
    userId: "u",
    tenantId: "t",
    membershipId: "m",
    permissions: new Map<string, Scope>(codes.map((c) => [c, "all"])),
    enabledModules: new Set(["core"]),
    actingAsSupport: false,
    requestId: "r",
    ip: "ip",
  };
}

const template = (key: string) =>
  roleTemplates.find((r) => r.key === key)!.permissions.map((p) => p.code);

describe("buildNavigation", () => {
  it("shows Dashboard but not Settings to an Employee-only user", () => {
    const nav = buildNavigation(ctxWith(template("employee")), ["core"]);
    expect(nav.map((n) => n.key)).toEqual(["dashboard"]);
  });

  it("shows Dashboard and Settings to an Owner", () => {
    const nav = buildNavigation(ctxWith(template("owner")), ["core"]);
    expect(nav.map((n) => n.key)).toEqual(["dashboard", "settings"]);
    expect(nav.every((n) => n.href.startsWith("/") && n.label && n.icon)).toBe(true);
  });

  it("omits an item whose module is not enabled even when the permission exists", () => {
    const nav = buildNavigation(ctxWith(template("owner")), []);
    expect(nav).toEqual([]);
  });

  it("shows Settings for any single settings-related permission", () => {
    for (const code of ["core.user.read", "core.audit.read", "core.module.manage"]) {
      expect(buildNavigation(ctxWith([code]), ["core"]).map((n) => n.key)).toEqual(["settings"]);
    }
  });

  it("shows nothing to a user without any relevant permission", () => {
    expect(buildNavigation(ctxWith([]), ["core"])).toEqual([]);
  });
});
