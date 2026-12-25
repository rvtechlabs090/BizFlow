import { describe, expect, it } from "vitest";
import { formatIsoDate, maskAccount, parseEmployeeQuery } from "./helpers";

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
