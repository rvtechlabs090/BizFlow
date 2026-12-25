import { describe, expect, it } from "vitest";
import { friendlyFailure, friendlyMessage } from "./errorMessages";

describe("friendlyMessage", () => {
  it.each([
    "LAST_OWNER",
    "PLAN_LIMIT",
    "ALREADY_MEMBER",
    "OWNER_ROLE_RESTRICTED",
    "SELF_ROLE_CHANGE",
    "GRANT_EXCEEDS_OWN_PERMISSIONS",
    "ROLE_NAME_TAKEN",
    "ROLE_IMMUTABLE",
    "BRANCH_NAME_TAKEN",
    "DEPARTMENT_NAME_TAKEN",
    "DEPARTMENT_CYCLE",
    "DEPARTMENT_NOT_EMPTY",
    "DESIGNATION_TITLE_TAKEN",
    "DESIGNATION_CYCLE",
    "DESIGNATION_IN_USE",
    "MODULE_CORE_REQUIRED",
    "MODULE_NOT_IN_PLAN",
    "MODULE_DEPENDENCY_DISABLED",
    "MODULE_REQUIRED_BY_OTHER",
    "PERMISSION_DENIED",
    "EMPLOYEE_NO_TAKEN",
    "NIC_TAKEN",
    "EMPLOYEE_EXITED",
    "MANAGER_CYCLE",
    "CREATE_BUSINESS_RATE_LIMITED",
  ])("maps %s to a sentence", (code) => {
    const m = friendlyMessage(code);
    expect(m).toBeTruthy();
    expect(m).toMatch(/[.]$/);
    expect(m).not.toContain(code);
  });

  it("returns undefined for unknown or missing codes", () => {
    expect(friendlyMessage("SOMETHING_ELSE")).toBeUndefined();
    expect(friendlyMessage(undefined)).toBeUndefined();
  });
});

describe("friendlyFailure", () => {
  it("replaces the message of a known code and keeps the rest", () => {
    const r = friendlyFailure({ ok: false, message: "x", code: "LAST_OWNER", values: { a: "1" } });
    expect(r).toMatchObject({ ok: false, code: "LAST_OWNER", values: { a: "1" } });
    expect((r as { message: string }).message).toMatch(/Owner/);
  });
  it("passes successes and unknown codes through", () => {
    const ok = { ok: true as const };
    expect(friendlyFailure(ok)).toBe(ok);
    const f = { ok: false as const, message: "keep", code: "OTHER" };
    expect(friendlyFailure(f)).toBe(f);
  });
});
