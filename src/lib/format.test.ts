import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime, formatLkr } from "./format";

describe("format", () => {
  // 2026-01-02T20:30Z is 3 Jan 2026 02:00 in Asia/Colombo (UTC+5:30, no DST)
  const d = new Date("2026-01-02T20:30:00Z");

  it("renders the Colombo calendar day, not the UTC one", () => {
    const out = formatDate(d);
    expect(out).toMatch(/\b3\b/);
    expect(out).not.toMatch(/\b2\b/);
    expect(out).toContain("2026");
    expect(out).toMatch(/Jan/);
  });

  it("renders the Colombo wall-clock time (02:00 / 2:00 AM)", () => {
    const out = formatDateTime(d);
    expect(out).toMatch(/\b3\b/);
    expect(out).toMatch(/\b0?2:00\b/);
    expect(out).not.toMatch(/20:30|8:30/);
  });
});

describe("formatLkr", () => {
  it("formats numbers and numeric strings", () => {
    expect(formatLkr(1234.5)).toMatch(/1,234\.50/);
    expect(formatLkr("1000")).toMatch(/1,000\.00/);
    expect(formatLkr(1234.5)).toMatch(/LKR|Rs/);
  });

  it("returns an em dash for non-numeric input", () => {
    expect(formatLkr(Number.NaN)).toBe("—");
    expect(formatLkr("abc")).toBe("—");
    expect(formatLkr("")).toBe("—");
  });
});
