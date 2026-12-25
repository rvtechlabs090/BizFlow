import { describe, expect, it } from "vitest";
import { grantsFromForm } from "./grants";

const catalog = [
  { code: "core.user.read", supportsScope: true },
  { code: "core.user.invite", supportsScope: false },
  { code: "core.role.manage", supportsScope: false },
];

function form(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

describe("grantsFromForm", () => {
  it("reads checked permissions with their scope", () => {
    const fd = form({ "perm:core.user.read": "on", "scope:core.user.read": "branch", "perm:core.user.invite": "on" });
    expect(grantsFromForm(fd, catalog)).toEqual([
      { code: "core.user.read", scope: "branch" },
      { code: "core.user.invite", scope: "all" },
    ]);
  });
  it("forces scope all when unsupported and ignores unknown codes", () => {
    const fd = form({ "perm:core.user.invite": "on", "scope:core.user.invite": "own", "perm:evil.code": "on" });
    expect(grantsFromForm(fd, catalog)).toEqual([{ code: "core.user.invite", scope: "all" }]);
  });
  it("falls back to the narrowest scope for an invalid value and skips unchecked rows", () => {
    const fd = form({ "perm:core.user.read": "on", "scope:core.user.read": "galaxy", "scope:core.role.manage": "all" });
    expect(grantsFromForm(fd, catalog)).toEqual([{ code: "core.user.read", scope: "own" }]);
  });
});
