import { describe, expect, it } from "vitest";
import { buildUpdateInput, describeHistoryValue, formatIsoDate, humanize, isUuid, maskAccount, parseEmployeeQuery } from "./helpers";

describe("maskAccount", () => {
  it("keeps only the last four characters", () => {
    expect(maskAccount("1234567890")).toBe("****7890");
  });
  it("masks short values completely and handles empty", () => {
    expect(maskAccount("123")).toBe("****");
    expect(maskAccount("1234")).toBe("****");
    expect(maskAccount("")).toBe("Not set");
    expect(maskAccount(null)).toBe("Not set");
  });
  it("ignores surrounding spaces", () => {
    expect(maskAccount("  98765432  ")).toBe("****5432");
  });
});

describe("parseEmployeeQuery", () => {
  const id = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
  it("applies defaults", () => {
    expect(parseEmployeeQuery({})).toEqual({ page: 1, pageSize: 25 });
  });
  it("reads filters and trims search", () => {
    expect(parseEmployeeQuery({ q: "  ann ", department: id, designation: id, branch: id, status: "active" })).toEqual({
      page: 1,
      pageSize: 25,
      search: "ann",
      departmentId: id,
      designationId: id,
      branchId: id,
      status: "active",
    });
  });
  it("bounds the page and drops invalid values", () => {
    expect(parseEmployeeQuery({ page: "0" }).page).toBe(1);
    expect(parseEmployeeQuery({ page: "-4" }).page).toBe(1);
    expect(parseEmployeeQuery({ page: "abc" }).page).toBe(1);
    expect(parseEmployeeQuery({ page: "99999999" }).page).toBe(10000);
    const q = parseEmployeeQuery({ department: "nope", status: "fired", q: "x".repeat(500) });
    expect(q.departmentId).toBeUndefined();
    expect(q.status).toBeUndefined();
    expect(q.search).toHaveLength(100);
  });
  it("takes the first of repeated params", () => {
    expect(parseEmployeeQuery({ q: ["a", "b"] }).search).toBe("a");
  });
});

describe("formatIsoDate", () => {
  it("formats a date-only string without shifting the day", () => {
    expect(formatIsoDate("2026-01-05")).toMatch(/\b5\b.*2026|2026.*\b5\b/);
    expect(formatIsoDate("2026-01-05")).toContain("Jan");
    expect(formatIsoDate("2026-12-31")).toMatch(/\b31\b/);
  });
  it("shows a dash for missing or malformed values", () => {
    expect(formatIsoDate(null)).toBe("Not set");
    expect(formatIsoDate("nope")).toBe("Not set");
  });
});

describe("buildUpdateInput", () => {
  const KEYS = ["firstName", "departmentId", "designationId", "branchId", "managerEmployeeId", "nic", "email"];
  const orig = { departmentId: "d1", designationId: "g1", branchId: "", managerEmployeeId: "m1" };
  const base = { firstName: "Ann", departmentId: "d1", designationId: "g1", branchId: "", managerEmployeeId: "m1", nic: "", email: "" };
  it("sends no org keys for an untouched form", () => {
    const r = buildUpdateInput(base, orig, true, KEYS);
    for (const k of ["departmentId", "designationId", "branchId", "managerEmployeeId"]) expect(k in r).toBe(false);
    expect(r.firstName).toBe("Ann");
    expect(r.email).toBeNull();
  });
  it("sends null for a deliberate None and the value for a change", () => {
    const r = buildUpdateInput({ ...base, departmentId: "", designationId: "g2" }, orig, true, KEYS);
    expect(r.departmentId).toBeNull();
    expect(r.designationId).toBe("g2");
    expect("managerEmployeeId" in r).toBe(false);
  });
  it("omits sensitive keys for non-holders", () => {
    expect("nic" in buildUpdateInput(base, orig, false, KEYS)).toBe(false);
    expect("nic" in buildUpdateInput(base, orig, true, KEYS)).toBe(true);
  });
});

describe("isUuid", () => {
  it("accepts uuids and rejects everything else", () => {
    expect(isUuid("0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b")).toBe(true);
    expect(isUuid("abc")).toBe(false);
    expect(isUuid("")).toBe(false);
    expect(isUuid(undefined)).toBe(false);
  });
});

describe("describeHistoryValue and humanize", () => {
  it("never shows ids", () => {
    const out = describeHistoryValue({ departmentId: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", managerEmployeeId: null });
    expect(out).not.toMatch(/0190/);
    expect(out).toBe("Department set, Manager none");
    expect(describeHistoryValue({ employmentType: "contract" })).toBe("Contract");
    expect(describeHistoryValue(null)).toBe("None");
  });
  it("humanizes", () => {
    expect(humanize("on_notice")).toBe("On notice");
  });
});

describe("parseEmployeeQuery extra", () => {
  it("handles floats, array pages and trims before limiting", () => {
    expect(parseEmployeeQuery({ page: "2.5" }).page).toBe(2);
    expect(parseEmployeeQuery({ page: ["3", "4"] }).page).toBe(3);
    expect(parseEmployeeQuery({ q: "   " + "y".repeat(150) }).search).toBe("y".repeat(100));
  });
});
