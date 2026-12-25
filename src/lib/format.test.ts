import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime } from "./format";

describe("format", () => {
  it("renders dates in Asia/Colombo (UTC+5:30)", () => {
    // 2026-01-01T20:00Z is already 2 Jan in Colombo
    const d = new Date("2026-01-01T20:00:00Z");
    expect(formatDate(d)).toContain("2");
    expect(formatDate(d)).toContain("2026");
    expect(formatDateTime(d)).toMatch(/1:30/);
  });
});
